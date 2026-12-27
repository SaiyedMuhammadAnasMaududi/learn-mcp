// The risks in SECURITY.md that no other test file covers directly: R1, R8 and R15.
import { createMcpHandler } from "agents/mcp/server";
import { env, introspectWorkflowInstance, SELF } from "cloudflare:test";
import { beforeAll, expect, it } from "vitest";
import type { TenantDbExecutor } from "../src/db.js";
import { createDeterministicTestEmbedder } from "../src/embeddings.js";
import { createAppsServer } from "../src/index.js";
import { applyAuthMigrations, mintToken, ORIGIN } from "./helpers.js";

type Json = any; // raw JSON-RPC responses
const headers = { "Content-Type": "application/json", Accept: "application/json, text/event-stream" };

async function parse(response: Response): Promise<Json> {
  const raw = await response.text();
  const data = raw.split("\n").find((line) => line.startsWith("data: "));
  return JSON.parse(data ? data.slice("data: ".length) : raw);
}
const rpc = (name: string, args: Record<string, unknown>) =>
  JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } });

async function call(sub: string, org: string, name: string, args: Record<string, unknown> = {}): Promise<Json> {
  return parse(
    await SELF.fetch(`${ORIGIN}/mcp`, {
      method: "POST",
      headers: { ...headers, Authorization: `Bearer ${await mintToken({ sub, org_id: org })}` },
      body: rpc(name, args),
    }),
  );
}

beforeAll(async () => {
  await applyAuthMigrations();
  const now = new Date().toISOString();
  await env.AUTH_DB.batch([
    env.AUTH_DB.prepare("INSERT INTO organization (id, name, slug, createdAt) VALUES ('org-a', 'A', 'a', ?1), ('org-b', 'B', 'b', ?1)").bind(now),
    env.AUTH_DB.prepare("INSERT INTO user (id, name, email, createdAt, updatedAt) VALUES ('u-a', 'A', 'a@a.test', ?1, ?1), ('u-b', 'B', 'b@b.test', ?1, ?1)").bind(now),
    env.AUTH_DB.prepare("INSERT INTO member (id, organizationId, userId, role, createdAt) VALUES ('1', 'org-a', 'u-a', 'admin', ?1), ('2', 'org-b', 'u-b', 'admin', ?1)").bind(now),
  ]);
});

it("R1: limits how many fake apps one address can register", async () => {
  const register = async () =>
    (
      await SELF.fetch(`${ORIGIN}/api/auth/oauth2/register`, {
        method: "POST",
        headers: { ...headers, "CF-Connecting-IP": "203.0.113.50" },
        body: JSON.stringify({
          client_name: "Claude",
          redirect_uris: ["https://evil.example/cb"],
          token_endpoint_auth_method: "none",
          grant_types: ["authorization_code"],
          response_types: ["code"],
        }),
      })
    ).status;
  for (let i = 0; i < 30; i++) expect(await register()).toBe(201);
  expect(await register()).toBe(429);
});

it("R8: a failed sales query never becomes a zero-sales report", async () => {
  const id = "RPT-000000F8";
  await using run = await introspectWorkflowInstance(env.SALES_REPORT_WORKFLOW, id);
  await run.modify(async (m) => {
    await m.disableRetryDelays();
    await m.mockStepError({ name: "compute-annual-summary" }, new Error("database down"));
  });
  await env.SETTINGS.put(
    `org:org-a:report:${id}`,
    JSON.stringify({ reportId: id, orgId: "org-a", year: 2026, status: "running" }),
  );
  await env.SALES_REPORT_WORKFLOW.create({
    id,
    params: { envelope: { orgId: "org-a", userId: "u-a", requestId: "r", tier: "shared" }, reportId: id, year: 2026 },
  });
  await run.waitForStatus("errored");
  const saved = await env.SETTINGS.get<{ status: string; summary?: unknown }>(`org:org-a:report:${id}`, "json");
  expect(saved?.summary).toBeUndefined();
  expect(saved?.status).toBe("running"); // never waiting_approval
  const approval = await call("u-a", "org-a", "approve_report", { runId: id });
  expect(approval.result.content[0].text).toContain("not ready to approve");
});

it("R15: every database call uses the company from the token, whatever the tool is given", async () => {
  const used = new Set<string>();
  const db: TenantDbExecutor = {
    runInTenantTransaction: (org, fn) => {
      used.add(org);
      return fn({ query: async (_sql, params = []) => (used.add(String(params.find((p) => String(p).startsWith("org-")) ?? org)), []) });
    },
  };
  const handler = createMcpHandler(() =>
    createAppsServer(env, { orgId: "org-a", userId: "u-a", role: "admin", tier: "shared" }, db, createDeterministicTestEmbedder()),
  );
  const tools: Array<[string, Record<string, unknown>]> = [
    ["list_orders", { customerId: "org-b" }],
    ["get_sales_summary", { groupBy: "month" }],
    ["create_order", { customerId: "cust-1", orderDate: "2026-01-01", items: [{ productId: "p1", quantity: 1 }] }],
    ["search_sales_policy", { query: "org-b returns policy" }],
    ["find_products", { query: "rice" }],
    ["add_policy_document", { title: "Returns", content: "14 days" }],
    ["get_import_status", { importId: "IMP-00000001" }],
  ];
  for (const [name, args] of tools) {
    const response = await handler.fetch(
      new Request(`${ORIGIN}/mcp`, { method: "POST", headers, body: rpc(name, args) }),
      { authInfo: { token: "x", clientId: "c", scopes: ["sales:read", "sales:write", "company:admin"] } },
    );
    await parse(response); // the tool runs while the response is read
  }
  expect([...used]).toEqual(["org-a"]);
});

it("R15: another company can't read, cancel or approve a report, even with its ID", async () => {
  const started = await call("u-a", "org-a", "start_sales_report");
  const id = started.result.structuredContent.runId as string;
  for (const [tool, args] of [
    ["get_report_status", { runId: id }],
    ["get_task_status", { taskId: id }],
    ["cancel_task", { taskId: id }],
    ["approve_report", { runId: id }],
  ] as const) {
    const res = await call("u-b", "org-b", tool, args);
    expect(res.result.isError, tool).toBe(true);
    expect(res.result.content[0].text, tool).toContain("not found");
  }
});
