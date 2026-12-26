import { env, SELF } from "cloudflare:test";
import { generateKeyPair, type JWTPayload } from "jose";
import { beforeAll, describe, expect, it } from "vitest";
import { toAuthInfo } from "../src/access-token.js";
import { TOOL_SCOPES } from "../src/scopes.js";
import { ALL_SCOPES, applyAuthMigrations, mintToken, ORIGIN } from "./helpers.js";

async function mcp(token: string | null, method: string, params: Record<string, unknown> = {}) {
  const response = await SELF.fetch(`${ORIGIN}/mcp`, {
    method: "POST",
    headers: {
      ...(token === null ? {} : { Authorization: `Bearer ${token}` }),
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  });
  const raw = await response.text();
  const data = raw.split("\n").find((line) => line.startsWith("data: "));
  return {
    status: response.status,
    challenge: response.headers.get("WWW-Authenticate") ?? "",
    body: raw ? JSON.parse(data ? data.slice("data: ".length) : raw) : null,
  };
}

const callTool = (token: string, name: string, args: Record<string, unknown> = {}) =>
  mcp(token, "tools/call", { name, arguments: args });

const admin: JWTPayload = { sub: "u-admin", org_id: "org-a" };
const member: JWTPayload = { sub: "u-member", org_id: "org-a" };
const past = Math.floor(Date.now() / 1000) - 60;

beforeAll(async () => {
  await applyAuthMigrations();
  const now = new Date().toISOString();
  await env.AUTH_DB.batch([
    env.AUTH_DB.prepare("INSERT INTO organization (id, name, slug, createdAt) VALUES ('org-a', 'A Co', 'a-co', ?1), ('org-b', 'B Co', 'b-co', ?1)").bind(now),
    env.AUTH_DB.prepare("INSERT INTO user (id, name, email, createdAt, updatedAt) VALUES ('u-admin', 'Ada', 'ada@a.test', ?1, ?1), ('u-member', 'Max', 'max@a.test', ?1, ?1)").bind(now),
    env.AUTH_DB.prepare("INSERT INTO member (id, organizationId, userId, role, createdAt) VALUES ('m1', 'org-a', 'u-admin', 'admin', ?1), ('m2', 'org-a', 'u-member', 'member', ?1)").bind(now),
    // A live opaque token, stored hashed the way Better Auth does it.
    env.AUTH_DB.prepare("INSERT INTO oauthAccessToken (id, token, clientId, userId, referenceId, expiresAt, createdAt, scopes) VALUES ('t1', ?1, 'c1', 'u-admin', 'org-a', '2099-01-01', ?2, ?3)").bind(
      Buffer.from(await crypto.subtle.digest("SHA-256", new TextEncoder().encode("opaque-token"))).toString("base64url"),
      now,
      ALL_SCOPES,
    ),
  ]);
});

describe("401: the token itself is not acceptable", () => {
  it("accepts a good token, so the refusals below mean something", async () => {
    expect((await mcp(await mintToken(admin), "tools/list")).status).toBe(200);
  });

  it("asks for sign-in when there is no token", async () => {
    const res = await mcp(null, "tools/list");
    expect(res.status).toBe(401);
    expect(res.challenge).toContain('scope="sales:read sales:write"');
    expect(res.challenge).toContain("resource_metadata=");
    expect(res.challenge).not.toContain("error=");
  });

  const refused: Array<[string, () => Promise<string>]> = [
    ["wrong issuer", () => mintToken({ ...admin, iss: "https://evil.test/api/auth" })],
    ["another server's audience", () => mintToken({ ...admin, aud: "https://other.test/mcp" })],
    ["no audience", () => mintToken({ ...admin, aud: undefined })],
    ["a second server in the audience", () => mintToken({ ...admin, aud: [`${ORIGIN}/mcp`, "https://other.test/mcp"] })],
    ["a lookalike host in the audience", () => mintToken({ ...admin, aud: [`${ORIGIN}/mcp`, `${ORIGIN}.evil.test/mcp`] })],
    ["expired", () => mintToken({ ...admin, exp: past })],
    ["no expiry", () => mintToken({ ...admin, exp: undefined })],
    ["no company", () => mintToken({ sub: "u-admin" })],
    ["an ID token", () => mintToken(admin, { typ: "JWT" })],
    ["signed with another key", async () => mintToken(admin, { key: (await generateKeyPair("EdDSA")).privateKey })],
    ["a live opaque token, bound to no server", async () => "opaque-token"],
  ];
  it.each(refused)("refuses: %s", async (_name, token) => {
    const res = await mcp(await token(), "tools/list");
    expect(res.status).toBe(401);
    expect(res.challenge).toContain('error="invalid_token"');
  });
});

describe("403: a genuine token without the right", () => {
  it("refuses everything without the read scope", async () => {
    const res = await mcp(await mintToken({ ...admin, scope: "openid profile" }), "resources/list");
    expect(res.status).toBe(403);
    expect(res.challenge).toContain('error="insufficient_scope"');
  });

  it("refuses a write tool to a read-only token, and names the scopes needed", async () => {
    const token = await mintToken({ ...admin, scope: "sales:read" });
    expect((await callTool(token, "list_my_companies")).status).toBe(200);
    const res = await callTool(token, "clear_draft");
    expect(res.status).toBe(403);
    expect(res.challenge).toContain('error="insufficient_scope"');
    expect(res.challenge).toContain('scope="sales:read sales:write"');
  });

  it("refuses an admin's token on an admin tool until the admin scope is granted", async () => {
    const token = await mintToken({ ...admin, scope: "sales:read sales:write" });
    const res = await callTool(token, "remove_member", { userId: "u-member" });
    expect(res.status).toBe(403);
    expect(res.challenge).toContain('scope="sales:read company:admin"');
    const still = await env.AUTH_DB.prepare("SELECT 1 FROM member WHERE userId = 'u-member'").first();
    expect(still).not.toBeNull();
  });

  it("still refuses a member who holds the admin scope: the role comes from the database", async () => {
    const res = await callTool(await mintToken(member), "remove_member", { userId: "u-admin" });
    expect(res.status).toBe(200);
    expect(res.body.result.isError).toBe(true);
    expect(res.body.result.content[0].text).toContain("403 Forbidden");
  });

  it("refuses a company the user is not in, without inviting another sign-in", async () => {
    const res = await mcp(await mintToken({ ...admin, org_id: "org-b" }), "tools/list");
    expect(res.status).toBe(403);
    expect(res.challenge).not.toContain("error=");
  });
});

describe("coverage", () => {
  it("lists exactly the tools that have scopes", async () => {
    const res = await mcp(await mintToken(admin), "tools/list");
    const names = res.body.result.tools.map((tool: { name: string }) => tool.name).sort();
    expect(names).toEqual(Object.keys(TOOL_SCOPES).sort());
  });

  it("never hands the raw token to the SDK or tools", () => {
    const info = toAuthInfo(
      { userId: "u", orgId: "o", clientId: "c", scopes: [], expiresAt: 1 },
      ORIGIN,
    );
    expect(info.token).toBe("redacted");
  });
});
