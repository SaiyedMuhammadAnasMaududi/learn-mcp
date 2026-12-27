import { tracing } from "cloudflare:workers";
import { createMessageBatch, env, runInDurableObject } from "cloudflare:test";
import { createMcpHandler } from "agents/mcp/server";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { describeQuery, type TenantDbExecutor } from "../../src/db.js";
import { createDeterministicTestEmbedder } from "../../src/embeddings.js";
import type { EventQueueMessage } from "../../src/events.js";
import { USER_LIMITS } from "../../src/guard.js";
import worker, { createAppsServer } from "../../src/index.js";
import { errorType, withSpan } from "../../src/telemetry.js";
import type { TenantContext } from "../../src/tenant.js";
import { applyAuthMigrations, confirmTwice, ORIGIN } from "../helpers.js";

type Json = any; // raw JSON-RPC responses and log lines

let logs: Json[] = [];
const query = vi.fn();
const db: TenantDbExecutor = { runInTenantTransaction: (_org, fn) => fn({ query }) };
const tenant: TenantContext = { orgId: "org-a", userId: "u-1", role: "member", tier: "shared", requestId: "req-1" };

beforeAll(async () => {
  await applyAuthMigrations();
  const now = new Date().toISOString();
  await env.AUTH_DB.batch([
    env.AUTH_DB.prepare("INSERT INTO organization (id, name, slug, createdAt) VALUES ('org-a', 'A', 'a', ?1)").bind(now),
    env.AUTH_DB.prepare("INSERT INTO user (id, name, email, createdAt, updatedAt) VALUES ('u-1', 'Ada', 'ada@a.test', ?1, ?1)").bind(now),
    env.AUTH_DB.prepare("INSERT INTO member (id, organizationId, userId, role, createdAt) VALUES ('m', 'org-a', 'u-1', 'member', ?1)").bind(now),
  ]);
});
beforeEach(() => {
  logs = [];
  query.mockReset().mockResolvedValue([]);
  for (const level of ["log", "warn", "error"] as const) {
    vi.spyOn(console, level).mockImplementation((line) => void logs.push({ level, ...JSON.parse(String(line)) }));
  }
});
afterEach(() => vi.restoreAllMocks());

async function call(name: string, args: Json = {}, options: { env?: Env; scopes?: string[] } = {}): Promise<Json> {
  const handler = createMcpHandler(() =>
    createAppsServer(options.env ?? env, tenant, db, createDeterministicTestEmbedder(), undefined, {
      clientId: "client-1",
      waitUntil: () => undefined,
    }),
  );
  const response = await handler.fetch(
    new Request(`${ORIGIN}/mcp`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
    }),
    { authInfo: { token: "x", clientId: "client-1", scopes: options.scopes ?? ["sales:read", "sales:write", "company:admin"] } },
  );
  const raw = await response.text();
  const data = raw.split("\n").find((line) => line.startsWith("data: "));
  return JSON.parse(data ? data.slice("data: ".length) : raw);
}
const toolCalls = () => logs.filter((line) => line.event === "tool_call");

describe("one log line for every tool call", () => {
  const who = { requestId: "req-1", orgId: "org-a", userId: "u-1", clientId: "client-1" };

  it("says who, which tool, how long and how it ended", async () => {
    await call("list_orders");
    expect(toolCalls()).toEqual([
      { level: "log", event: "tool_call", ...who, tool: "list_orders", result: "ok", durationMs: expect.any(Number) },
    ]);
  });

  it.each([
    ["forbidden", "remove_member", { userId: "u-2" }, "denied"],
    ["not_found", "get_import_status", { importId: "IMP-00000001" }, "error"],
    ["rejected", "submit_draft", {}, "error"],
    ["not_confirmed", "bulk_import_orders", { csv: "customer_id,order_date,product_id,quantity\nc1,2026-01-01,p1,1", confirmationToken: "made-up" }, "error"],
  ])("gives the reason: %s", async (errorType, tool, args, result) => {
    await call(tool, args);
    expect(toolCalls()).toEqual([expect.objectContaining({ ...who, tool, result, errorType })]);
  });

  it("marks our own failures as errors, and links them to the reference the user sees", async () => {
    query.mockRejectedValue(Object.assign(new Error('relation "secret_table" does not exist'), { code: "42P01" }));
    const text = (await call("list_orders")).result.content[0].text;
    const failure = logs.find((line) => line.event === "tool_error");
    expect(text).toContain(failure.reference);
    expect(failure.errorType).toBe("Error 42P01");
    expect(toolCalls()[0]).toMatchObject({ level: "error", result: "error", errorType: "internal" });
    expect(JSON.stringify(logs)).not.toContain("secret_table");
  });

  it("includes calls that never ran: wrong arguments, missing scope, too many calls", async () => {
    await call("list_orders", { limit: 999, note: "PRIVATE" });
    expect(toolCalls()[0]).toMatchObject({ result: "error", errorType: "invalid_arguments", fields: ["limit", "(unknown argument)"] });
    expect(JSON.stringify(logs)).not.toMatch(/999|PRIVATE|note/);

    logs = [];
    await call("clear_draft", {}, { scopes: ["sales:read"] });
    expect(toolCalls()).toEqual([expect.objectContaining({ tool: "clear_draft", result: "denied", errorType: "insufficient_scope" })]);

    logs = [];
    const user = env.USER_STATE.get(env.USER_STATE.idFromName("org:org-a:user:u-1"));
    await runInDurableObject(user, (_object, state) =>
      state.storage.put("rate:read", { windowStartMs: Date.now(), count: USER_LIMITS.read.limit }),
    );
    await call("list_orders");
    expect(toolCalls()).toEqual([expect.objectContaining({ result: "denied", errorType: "rate_limited" })]);
    await runInDurableObject(user, (_object, state) => state.storage.delete("rate:read"));
  });

  it("never repeats arguments or results", async () => {
    query.mockResolvedValue([{ id: "ORD-1", customer_name: "PRIVATE NAME", total_cents: 987654 }]);
    await call("list_orders", { customerId: "cust-kf", startDate: "2026-01-02" });
    expect(JSON.stringify(logs)).not.toMatch(/PRIVATE|987654|2026-01-02/);
  });
});

describe("background work", () => {
  it("carries the request ID from the tool call into its queue messages", async () => {
    const sent: Json[] = [];
    const queued = { ...env, SETTINGS: env.SETTINGS, ORDER_IMPORTS: { send: async (m: Json) => void sent.push(m) } } as unknown as Env;
    const csv = "customer_id,order_date,product_id,quantity\nc1,2026-01-01,p1,1";
    await confirmTwice((args) => call("bulk_import_orders", args, { env: queued }), { csv });
    expect(sent.map((m) => m.envelope.requestId)).toEqual(["req-1"]);
  });

  it("logs each delivery, and a failure before it is retried", async () => {
    const body: EventQueueMessage = {
      envelope: { orgId: "org-a", userId: "u-1", requestId: "req-9", tier: "shared" },
      event: { id: "evt-1", type: "order.created", orgId: "org-a", createdAt: new Date().toISOString(), payload: { orderId: "ORD-1" } },
    };
    const deliver = (target: Env) =>
      worker.queue(
        createMessageBatch<EventQueueMessage>("sales-events-step-17-v2", [{ id: "m1", timestamp: new Date(), attempts: 2, body }]),
        target,
      );
    await deliver(env);
    await deliver({ ...env, AUTH_DB: { prepare: () => { throw new TypeError("PRIVATE"); } } } as unknown as Env);
    expect(logs).toEqual([
      expect.objectContaining({ level: "log", event: "event_delivery", requestId: "req-9", delivered: true }),
      expect.objectContaining({ level: "error", event: "event_delivery_failed", requestId: "req-9", attempt: 2, errorType: "TypeError" }),
    ]);
    expect(JSON.stringify(logs)).not.toContain("PRIVATE");
  });
});

describe("spans", () => {
  it("wraps a tool call, with IDs and the outcome only", async () => {
    const names: string[] = [];
    const attributes: Json[] = [];
    vi.spyOn(tracing, "enterSpan").mockImplementation(((name: string, work: (span: unknown) => unknown) => {
      names.push(name);
      return work({ setAttribute: (k: string, v: unknown) => attributes.push({ [k]: v }), setAttributes: (a: Json) => attributes.push(a) });
    }) as never);
    await call("get_import_status", { importId: "IMP-00000001" });
    expect(names).toEqual(["tool get_import_status"]);
    expect(Object.assign({}, ...attributes)).toEqual({
      "org.id": "org-a", "user.id": "u-1", "tool.result": "error", "error.type": "not_found",
    });
  });

  it("returns the work's value, and passes its error on unchanged", async () => {
    expect(await withSpan("test", {}, async () => 42)).toBe(42);
    const error = new Error("boom");
    await expect(withSpan("test", {}, () => Promise.reject(error))).rejects.toBe(error);
  });

  it.each([
    ["\n      SELECT o.id FROM orders o WHERE o.org_id = $1", "SELECT orders"],
    ["INSERT INTO import_rows (org_id) SELECT 1 FROM imports", "INSERT import_rows"],
    ["UPDATE imports SET status = 'cancelled'", "UPDATE imports"],
    ["DELETE FROM policy_passages WHERE org_id = $1", "DELETE policy_passages"],
  ])("names a query without its values", (sql, summary) => {
    expect(describeQuery(sql)).toBe(summary);
  });

  it("describes any thrown value by type, never by message", () => {
    expect(errorType(new TypeError("PRIVATE"))).toBe("TypeError");
    expect(errorType("PRIVATE")).toBe("unknown");
    expect(errorType(undefined)).toBe("unknown");
  });
});
