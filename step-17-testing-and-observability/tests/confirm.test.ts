import { createRequestStateCodec } from "@modelcontextprotocol/server";
import { createMcpHandler } from "agents/mcp/server";
import { env, runInDurableObject, SELF } from "cloudflare:test";
import { beforeEach, beforeAll, describe, expect, it, vi } from "vitest";
import { confirmationBinding } from "../src/confirm.js";
import type { TenantDbExecutor } from "../src/db.js";
import { createDeterministicTestEmbedder } from "../src/embeddings.js";
import { createAppsServer } from "../src/index.js";
import type { TenantContext } from "../src/tenant.js";
import { applyAuthMigrations, confirmTwice, mintToken, ORIGIN } from "./helpers.js";

type Json = any; // raw JSON-RPC responses
interface Caller {
  sub: string;
  org_id: string;
}
const ada: Caller = { sub: "u-ada", org_id: "org-a" };
const bob: Caller = { sub: "u-bob", org_id: "org-a" }; // second admin, same company
const eve: Caller = { sub: "u-eve", org_id: "org-b" }; // admin of another company

const FORM = { elicitation: { form: {} } };

/** A tools/call. With `capabilities` it is a 2026-07-28 client, without it an older one. */
function request(
  name: string,
  args: Record<string, unknown>,
  retry: Record<string, unknown> = {},
  capabilities?: Record<string, unknown>,
): { headers: Record<string, string>; body: string } {
  const meta = capabilities && {
    _meta: {
      "io.modelcontextprotocol/protocolVersion": "2026-07-28",
      "io.modelcontextprotocol/clientInfo": { name: "test", version: "1" },
      "io.modelcontextprotocol/clientCapabilities": capabilities,
    },
  };
  return {
    headers: {
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
      ...(capabilities
        ? { "MCP-Protocol-Version": "2026-07-28", "Mcp-Method": "tools/call", "Mcp-Name": name }
        : {}),
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: { name, arguments: args, ...retry, ...meta },
    }),
  };
}

async function parse(response: Response): Promise<Json> {
  const raw = await response.text();
  const data = raw.split("\n").find((line) => line.startsWith("data: "));
  return JSON.parse(data ? data.slice("data: ".length) : raw);
}

async function call(who: Caller, ...rest: Parameters<typeof request>): Promise<Json> {
  const { headers, body } = request(...rest);
  const token = await mintToken({ ...who });
  return parse(
    await SELF.fetch(`${ORIGIN}/mcp`, {
      method: "POST",
      headers: { ...headers, Authorization: `Bearer ${token}` },
      body,
    }),
  );
}

const typed = (text: string) => ({ confirm: { action: "accept", content: { confirm: text } } });
const target = { userId: "u-max" };
const remove = (who: Caller, retry = {}, args: Record<string, unknown> = target) =>
  call(who, "remove_member", args, retry, FORM);

async function isMember(userId = "u-max"): Promise<boolean> {
  return (await env.AUTH_DB.prepare("SELECT 1 FROM member WHERE userId = ?1").bind(userId).first()) !== null;
}

async function expectRefused(response: Json): Promise<void> {
  expect(response.result.isError).toBe(true);
  expect(response.result.content[0].text).toContain("Nothing was changed");
  expect(await isMember()).toBe(true);
}

beforeAll(applyAuthMigrations);
beforeEach(async () => {
  // These tests make more calls a minute than one person may, so start each with a fresh count.
  const stub = env.USER_STATE.get(env.USER_STATE.idFromName("org:org-a:user:u-ada"));
  await runInDurableObject(stub, (_object, state) => state.storage.delete("rate:write"));
  const now = new Date().toISOString();
  await env.AUTH_DB.batch([
    env.AUTH_DB.prepare("DELETE FROM member"),
    env.AUTH_DB.prepare("INSERT OR IGNORE INTO organization (id, name, slug, createdAt) VALUES ('org-a', 'A', 'a', ?1), ('org-b', 'B', 'b', ?1)").bind(now),
    env.AUTH_DB.prepare("INSERT OR IGNORE INTO user (id, name, email, createdAt, updatedAt) VALUES ('u-ada', 'Ada', 'ada@a.test', ?1, ?1), ('u-bob', 'Bob', 'bob@a.test', ?1, ?1), ('u-max', 'Max', 'max@a.test', ?1, ?1), ('u-eve', 'Eve', 'eve@b.test', ?1, ?1)").bind(now),
    // Max is also in Eve's company, so her replay fails on the seal and not on "no such member".
    env.AUTH_DB.prepare("INSERT INTO member (id, organizationId, userId, role, createdAt) VALUES ('1', 'org-a', 'u-ada', 'admin', ?1), ('2', 'org-a', 'u-bob', 'admin', ?1), ('3', 'org-a', 'u-max', 'member', ?1), ('4', 'org-b', 'u-eve', 'admin', ?1), ('5', 'org-b', 'u-max', 'member', ?1)").bind(now),
  ]);
});

describe("form confirmation", () => {
  it("says what will happen, changes nothing, then acts once the word is typed", async () => {
    const asked = await remove(ada);
    expect(asked.result.resultType).toBe("input_required");
    const form = asked.result.inputRequests.confirm.params;
    expect(form.mode).toBe("form");
    expect(form.message).toContain('"Max"');
    expect(form.message).toContain("Type REMOVE to confirm");
    expect(Object.keys(form.requestedSchema.properties)).toEqual(["confirm"]);
    expect(await isMember()).toBe(true);

    const done = await remove(ada, {
      requestState: asked.result.requestState,
      inputResponses: typed("REMOVE"),
    });
    expect(done.result.structuredContent).toEqual({ removed: true, userId: "u-max" });
  });

  const state = async (who = ada, args: Record<string, unknown> = target) =>
    (await remove(who, {}, args)).result.requestState as string;

  it("refuses a missing state", async () => {
    await expectRefused(await remove(ada, { inputResponses: typed("REMOVE") }));
  });

  it("refuses a changed state", async () => {
    const sealed = await state();
    const [version, body, mac] = sealed.split(".");
    const payload = JSON.parse(Buffer.from(body, "base64url").toString());
    payload.exp += 3600; // try to extend it
    const forged = [version, Buffer.from(JSON.stringify(payload)).toString("base64url"), mac].join(".");
    await expectRefused(await remove(ada, { requestState: forged, inputResponses: typed("REMOVE") }));
  });

  it("refuses an expired state", async () => {
    const expired = await createRequestStateCodec({
      key: env.CONFIRMATION_KEY,
      ttlSeconds: -5,
      bind: () => confirmationBinding({ orgId: "org-a", userId: "u-ada" }, "remove_member", target),
    }).mint({ id: "x", via: "form" }, {} as never);
    await expectRefused(await remove(ada, { requestState: expired, inputResponses: typed("REMOVE") }));
  });

  it("refuses another user's state, even an admin of the same company", async () => {
    await expectRefused(await remove(bob, { requestState: await state(), inputResponses: typed("REMOVE") }));
  });

  it("refuses a state replayed by a user from another company", async () => {
    await expectRefused(await remove(eve, { requestState: await state(), inputResponses: typed("REMOVE") }));
    const inB = await env.AUTH_DB.prepare("SELECT 1 FROM member WHERE organizationId = 'org-b' AND userId = 'u-max'").first();
    expect(inB).not.toBeNull();
  });

  it("refuses a state made for other arguments", async () => {
    const forBob = await state(ada, { userId: "u-bob" });
    await expectRefused(await remove(ada, { requestState: forBob, inputResponses: typed("REMOVE") }));
  });

  it("refuses a state made for another tool", async () => {
    const other = await call(ada, "generate_sales_report", { fullHistory: true }, {}, FORM);
    await expectRefused(
      await remove(ada, { requestState: other.result.requestState, inputResponses: typed("REMOVE") }),
    );
  });

  it("refuses the wrong word", async () => {
    await expectRefused(await remove(ada, { requestState: await state(), inputResponses: typed("yes") }));
  });

  it.each(["decline", "cancel"])("changes nothing when the user chooses %s", async (action) => {
    await expectRefused(
      await remove(ada, { requestState: await state(), inputResponses: { confirm: { action } } }),
    );
  });

  it("refuses a second use", async () => {
    const retry = { requestState: await state(), inputResponses: typed("REMOVE") };
    expect((await remove(ada, retry)).result.isError).not.toBe(true);
    // Max is invited back; the old confirmation must not remove them again.
    await env.AUTH_DB.prepare("INSERT INTO member (id, organizationId, userId, role, createdAt) VALUES ('6', 'org-a', 'u-max', 'member', '2026-01-01')").run();
    await expectRefused(await remove(ada, retry));
  });

  it("refuses an admin who was demoted between the two calls", async () => {
    const sealed = await state();
    await env.AUTH_DB.prepare("UPDATE member SET role = 'member' WHERE userId = 'u-ada'").run();
    const res = await remove(ada, { requestState: sealed, inputResponses: typed("REMOVE") });
    expect(res.result.content[0].text).toContain("403 Forbidden");
    expect(await isMember()).toBe(true);
  });

  it("doesn't let a client that can show forms use the fallback instead", async () => {
    const asked = await call(ada, "remove_member", target);
    const { confirmationToken } = asked.result.structuredContent;
    await expectRefused(await remove(ada, {}, { ...target, confirmationToken, confirmationText: "REMOVE" }));
  });
});

describe("two-call fallback", () => {
  const removeOld = (who: Caller) => (args: Record<string, unknown>) => call(who, "remove_member", args);

  it("returns a summary first and acts on the second call", async () => {
    const asked = (await removeOld(ada)(target)).result;
    expect(asked.structuredContent.status).toBe("confirmation_required");
    expect(asked.content[0].text).toContain("Nothing has changed yet");
    expect(await isMember()).toBe(true);
    const done = await confirmTwice(removeOld(ada), target);
    expect(done.result.structuredContent.removed).toBe(true);
  });

  it("is used for a client that supports only URL elicitation", async () => {
    const asked = await call(ada, "remove_member", target, {}, { elicitation: { url: {} } });
    expect(asked.result.structuredContent.status).toBe("confirmation_required");
  });

  it.each<[string, Caller, Record<string, unknown>]>([
    ["another user", bob, {}],
    ["a user from another company", eve, {}],
    ["no token", ada, { confirmationToken: undefined }],
    ["a changed token", ada, { confirmationToken: "v1.e30.AAAA" }],
    ["no typed text", ada, { confirmationText: undefined }],
  ])("refuses: %s", async (_name, who, change) => {
    const { confirmationToken } = (await removeOld(ada)(target)).result.structuredContent;
    await expectRefused(
      await removeOld(who)({ ...target, confirmationToken, confirmationText: "REMOVE", ...change }),
    );
  });
});

describe("rules a confirmation can't override", () => {
  it("keeps the last admin", async () => {
    await env.AUTH_DB.prepare("UPDATE member SET role = 'member' WHERE userId = 'u-bob'").run();
    const res = await confirmTwice((args) => call(ada, "remove_member", args), { userId: "u-ada" });
    expect(res.result.content[0].text).toContain("last admin");
    expect(await isMember("u-ada")).toBe(true);
  });

  it("stops an admin removing an owner", async () => {
    await env.AUTH_DB.prepare("UPDATE member SET role = 'owner' WHERE userId = 'u-bob'").run();
    const res = await call(ada, "remove_member", { userId: "u-bob" });
    expect(res.result.content[0].text).toContain("only an owner");
  });

  it("stops a member cancelling a colleague's report", async () => {
    const started = await call(ada, "start_sales_report", { year: 2026 });
    const max = { sub: "u-max", org_id: "org-a" };
    const res = await call(max, "cancel_task", { taskId: started.result.structuredContent.runId });
    expect(res.result.content[0].text).toContain("403 Forbidden");
  });
});

describe("tools that write to Postgres", () => {
  // A stub database, so we can see whether anything was written.
  const query = vi.fn();
  const db: TenantDbExecutor = { runInTenantTransaction: (_org, fn) => fn({ query }) };
  const tenant: TenantContext = { orgId: "org-a", userId: "u-ada", role: "admin", tier: "shared" };
  const callStubbed = async (name: string, args: Record<string, unknown>): Promise<Json> => {
    const handler = createMcpHandler(() =>
      createAppsServer(env, tenant, db, createDeterministicTestEmbedder()),
    );
    return parse(
      await handler.fetch(
        new Request(`${ORIGIN}/mcp`, { method: "POST", ...request(name, args) }),
        { authInfo: { token: "x", clientId: "c1", scopes: ["sales:read", "sales:write", "company:admin"] } },
      ),
    );
  };
  const writes = () => query.mock.calls.filter(([sql]) => /INSERT|UPDATE|DELETE/.test(String(sql)) && !String(sql).includes("audit_log"));

  beforeEach(() => query.mockReset());

  it("asks before a bulk import, with the number of orders", async () => {
    const csv = "customer_id,order_date,product_id,quantity\nc1,2026-01-01,p1,2\nc1,2026-01-02,p1,3";
    const res = await callStubbed("bulk_import_orders", { csv });
    expect(res.result.structuredContent.summary).toContain("up to 2 new order(s)");
    expect(writes()).toEqual([]);
  });

  it("says whether a policy document is added or replaced", async () => {
    const document = { title: "Returns", content: "Returns within 14 days." };
    query.mockResolvedValue([{ title: "Returns", passage_count: 7 }]);
    const replacing = await callStubbed("add_policy_document", document);
    expect(replacing.result.structuredContent.summary).toContain("7 passage(s)");
    expect(writes()).toEqual([]);

    query.mockResolvedValue([]);
    const adding = await callStubbed("add_policy_document", document);
    expect(adding.result.structuredContent.typeToConfirm).toBe("ADD");
    expect(writes()).toEqual([]);
  });
});
