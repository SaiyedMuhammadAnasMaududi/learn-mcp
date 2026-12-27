import { createMcpHandler } from "agents/mcp/server";
import { env, runInDurableObject, SELF } from "cloudflare:test";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { createAuth } from "../src/auth.js";
import type { TenantDbExecutor } from "../src/db.js";
import { createDeterministicTestEmbedder } from "../src/embeddings.js";
import { COMPANY_COSTLY_LIMIT, USER_LIMITS } from "../src/guard.js";
import { createAppsServer } from "../src/index.js";
import { tenantObjectName, type TenantContext } from "../src/tenant.js";
import { applyAuthMigrations, mintToken, ORIGIN } from "./helpers.js";

type Json = any; // raw JSON-RPC responses
const headers = { "Content-Type": "application/json", Accept: "application/json, text/event-stream" };
const body = (name: string, args: Record<string, unknown>) =>
  JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } });

async function parse(response: Response): Promise<Json> {
  const raw = await response.text();
  const data = raw.split("\n").find((line) => line.startsWith("data: "));
  return JSON.parse(data ? data.slice("data: ".length) : raw);
}
async function call(sub: string, name: string, args: Record<string, unknown> = {}): Promise<Json> {
  const token = await mintToken({ sub, org_id: "org-a" });
  return parse(
    await SELF.fetch(`${ORIGIN}/mcp`, {
      method: "POST",
      headers: { ...headers, Authorization: `Bearer ${token}` },
      body: body(name, args),
    }),
  );
}
const objectFor = (userId?: string) =>
  env.USER_STATE.get(env.USER_STATE.idFromName(tenantObjectName("org-a", userId)));
const useUp = (bucket: string, count: number, userId?: string) =>
  runInDurableObject(objectFor(userId), (_object, state) =>
    state.storage.put(`rate:${bucket}`, { windowStartMs: Date.now(), count }),
  );

beforeAll(async () => {
  await applyAuthMigrations();
  const now = new Date().toISOString();
  await env.AUTH_DB.batch([
    env.AUTH_DB.prepare("INSERT INTO organization (id, name, slug, createdAt) VALUES ('org-a', 'A', 'a', ?1)").bind(now),
    env.AUTH_DB.prepare("INSERT INTO user (id, name, email, createdAt, updatedAt) VALUES ('u-ada', 'Ada Lovelace', 'ada@a.test', ?1, ?1), ('u-max', 'Max', 'max@a.test', ?1, ?1)").bind(now),
    env.AUTH_DB.prepare("INSERT INTO member (id, organizationId, userId, role, createdAt) VALUES ('1', 'org-a', 'u-ada', 'admin', ?1), ('2', 'org-a', 'u-max', 'member', ?1)").bind(now),
  ]);
});
afterEach(() => vi.restoreAllMocks());

describe("rate limits", () => {
  it.each([
    ["read", "list_my_companies", {}],
    ["write", "add_to_draft", { productId: "p1", quantity: 1 }],
    ["costly", "start_sales_report", {}],
  ] as const)("limits %s tools per user", async (kind, tool, args) => {
    await useUp(kind, USER_LIMITS[kind].limit - 1, "u-ada");
    expect((await call("u-ada", tool, args)).result.isError).not.toBe(true); // the last one allowed
    const refused = await call("u-ada", tool, args);
    expect(refused.result.content[0].text).toMatch(/Too many requests\. Try again in \d+ second/);
    expect((await call("u-max", tool, args)).result.isError).not.toBe(true); // others are unaffected
  });

  it("limits costly tools for the whole company", async () => {
    await useUp("costly", 0, "u-max");
    await useUp("costly", COMPANY_COSTLY_LIMIT.limit);
    expect((await call("u-max", "start_sales_report")).result.content[0].text).toContain("Too many requests");
  });

  it("starts again after the window", async () => {
    const stub = objectFor("u-window");
    expect((await stub.consumeRate("x", 1, 50)).allowed).toBe(true);
    expect((await stub.consumeRate("x", 1, 50)).allowed).toBe(false);
    await new Promise((resolve) => setTimeout(resolve, 60));
    expect((await stub.consumeRate("x", 1, 50)).allowed).toBe(true);
  });

  it("limits password guesses per address, and counts them in D1", async () => {
    const guess = async (ip: string) =>
      (
        await SELF.fetch(`${ORIGIN}/api/auth/sign-in/email`, {
          method: "POST",
          headers: { ...headers, Origin: ORIGIN, "CF-Connecting-IP": ip },
          body: JSON.stringify({ email: "ada@a.test", password: "wrong-password" }),
        })
      ).status;
    for (let i = 0; i < 10; i++) expect(await guess("203.0.113.7")).toBe(401);
    expect(await guess("203.0.113.7")).toBe(429);
    expect(await guess("203.0.113.8")).toBe(401);
    const saved = await env.AUTH_DB.prepare("SELECT COUNT(*) AS n FROM rateLimit").first<{ n: number }>();
    expect(saved?.n).toBeGreaterThan(0);
  });
});

describe("audit log", () => {
  const query = vi.fn();
  const db: TenantDbExecutor = { runInTenantTransaction: (_org, fn) => fn({ query }) };

  /** Call one tool and return the row it writes to audit_log. */
  async function audited(role: TenantContext["role"], name: string, args: Record<string, unknown> = {}) {
    const pending: Promise<unknown>[] = [];
    const tenant: TenantContext = { orgId: "org-a", userId: "u-audit", role, tier: "shared" };
    const handler = createMcpHandler(() =>
      createAppsServer(env, tenant, db, createDeterministicTestEmbedder(), undefined, {
        clientId: "client-1",
        waitUntil: (work) => void pending.push(work),
      }),
    );
    await parse(
      await handler.fetch(new Request(`${ORIGIN}/mcp`, { method: "POST", headers, body: body(name, args) }), {
        authInfo: { token: "x", clientId: "client-1", scopes: ["sales:read", "sales:write", "company:admin"] },
      }),
    );
    await Promise.all(pending);
    const rows = query.mock.calls.filter(([sql]) => String(sql).includes("INSERT INTO audit_log"));
    query.mockClear();
    expect(rows).toHaveLength(1);
    const [org, actor, client, tool, target, result] = rows[0][1] as unknown[];
    return { org, actor, client, tool, target, result };
  }

  it("records who, which tool, what it touched and how it ended", async () => {
    query.mockResolvedValue([]);
    const who = { org: "org-a", actor: "u-audit", client: "client-1" };
    expect(await audited("member", "list_orders")).toEqual({ ...who, tool: "list_orders", target: null, result: "ok" });
    expect(await audited("admin", "remove_member", { userId: "u-max" })).toEqual({ ...who, tool: "remove_member", target: "u-max", result: "asked" });
    expect(await audited("member", "remove_member", { userId: "u-max" })).toEqual({ ...who, tool: "remove_member", target: "u-max", result: "denied" });
    expect(await audited("member", "get_import_status", { importId: "IMP-00000001" })).toEqual({ ...who, tool: "get_import_status", target: "IMP-00000001", result: "error" });
  });

  it("still answers when the audit write fails, and says so in the log", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
    query.mockImplementation(async (sql: string) => {
      if (sql.includes("audit_log")) throw new Error("db down");
      return [];
    });
    expect((await audited("member", "list_orders")).result).toBe("ok");
    expect(error.mock.calls.flat().join()).toContain("audit_write_failed");
    query.mockReset();
  });
});

describe("secrets", () => {
  it.each(["", "short", "replace-with-32-byte-random-secret"])("won't start sign-in with the secret %j", (secret) => {
    expect(() => createAuth({ ...env, BETTER_AUTH_SECRET: secret }, ORIGIN)).toThrow("BETTER_AUTH_SECRET");
  });

  it("keeps secrets, tokens and personal data out of logs, errors and results", async () => {
    const lines: string[] = [];
    for (const level of ["log", "info", "warn", "error", "debug"] as const) {
      vi.spyOn(console, level).mockImplementation((...args) => void lines.push(args.map(String).join(" ")));
    }
    const token = await mintToken({ sub: "u-ada", org_id: "org-a" });
    const responses: string[] = [];
    const mcp = async (bearer: string, name: string, args: Record<string, unknown>) => {
      const res = await SELF.fetch(`${ORIGIN}/mcp`, {
        method: "POST",
        headers: { ...headers, Authorization: `Bearer ${bearer}` },
        body: body(name, args),
      });
      responses.push(await res.text(), JSON.stringify([...res.headers]));
    };
    await mcp(token, "list_orders", {}); // no Postgres here, so this fails inside the driver
    await mcp(token, "remove_member", { userId: "u-max" });
    await mcp(`${token}x`, "list_orders", {});
    for (const password of ["wrong-password-1", "wrong-password-2"]) {
      const res = await SELF.fetch(`${ORIGIN}/api/auth/sign-in/email`, {
        method: "POST",
        headers: { ...headers, Origin: ORIGIN, "CF-Connecting-IP": "203.0.113.99" },
        body: JSON.stringify({ email: "ada@a.test", password }),
      });
      responses.push(await res.text());
    }
    expect(lines.length).toBeGreaterThan(0);
    const secrets = [token, env.BETTER_AUTH_SECRET, env.CONFIRMATION_KEY, "stockroom_app", "wrong-password"];
    for (const secret of secrets) {
      expect(lines.join("\n")).not.toContain(secret);
      expect(responses.join("\n")).not.toContain(secret);
    }
    expect(lines.join("\n")).not.toMatch(/ada@a\.test|Ada Lovelace/);
  });

  it("rotates BETTER_AUTH_SECRET the way SECURITY.md says", async () => {
    const sign = (secret: string) =>
      createAuth({ ...env, BETTER_AUTH_SECRET: secret }, ORIGIN).api.signJWT({ body: { payload: { sub: "x" } } });
    await env.AUTH_DB.prepare("DELETE FROM jwks").run();
    const [first, second] = ["first-secret-0123456789-0123456789", "second-secret-0123456789-0123456789"];
    expect((await sign(first)).token).toBeTruthy();
    await expect(sign(second)).rejects.toThrow(); // the stored signing key is encrypted with the old secret
    await env.AUTH_DB.prepare("DELETE FROM jwks").run();
    expect((await sign(second)).token).toBeTruthy();
  });
});
