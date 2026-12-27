import { env, SELF } from "cloudflare:test";
import { decodeJwt } from "jose";
import { beforeAll, expect, it } from "vitest";
import { applyAuthMigrations, ORIGIN } from "./helpers.js";

const REDIRECT = "https://client.test/callback";
let cookie = "";

const post = (path: string, body: unknown) =>
  SELF.fetch(`${ORIGIN}/api/auth${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "application/json", Origin: ORIGIN, cookie },
    body: JSON.stringify(body),
  });

beforeAll(applyAuthMigrations);

it("signs up, consents and gets a short token bound to this server and one company", async () => {
  const registered = await post("/oauth2/register", {
    client_name: "Claude <b>",
    redirect_uris: [REDIRECT],
    token_endpoint_auth_method: "none",
    grant_types: ["authorization_code", "refresh_token"],
    response_types: ["code"],
  });
  expect(registered.status).toBe(201);
  const { client_id: clientId } = await registered.json<{ client_id: string }>();

  const signedUp = await post("/sign-up/email", {
    email: "new@company.test",
    password: "correct-horse-battery",
    name: "New User",
  });
  expect(signedUp.status).toBe(200);
  cookie = signedUp.headers.getSetCookie().map((c) => c.split(";")[0]).join("; ");

  const verifier = "v".repeat(64);
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier));
  const query = new URLSearchParams({
    response_type: "code",
    client_id: clientId,
    redirect_uri: REDIRECT,
    scope: "sales:read sales:write",
    state: "s1",
    code_challenge: Buffer.from(digest).toString("base64url"),
    code_challenge_method: "S256",
    resource: `${ORIGIN}/mcp`,
  });
  const authorize = await SELF.fetch(`${ORIGIN}/api/auth/oauth2/authorize?${query}`, {
    headers: { cookie },
    redirect: "manual",
  });
  const consentUrl = new URL(authorize.headers.get("location") ?? "", ORIGIN);
  expect(consentUrl.pathname).toBe("/consent");

  // The page names the app as unverified and shows where access goes, both escaped.
  const page = await (await SELF.fetch(consentUrl.href, { headers: { cookie } })).text();
  expect(page).toContain("client.test");
  expect(page).toContain("Claude &#60;b&#62;");
  expect(page).toContain("verified that name");

  const consented = await post("/oauth2/consent", {
    accept: true,
    oauth_query: consentUrl.search.slice(1),
  });
  const { url } = await consented.json<{ url: string }>();
  const code = new URL(url).searchParams.get("code") ?? "";
  expect(code).not.toBe("");

  const tokens = await SELF.fetch(`${ORIGIN}/api/auth/oauth2/token`, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "authorization_code",
      client_id: clientId,
      code,
      code_verifier: verifier,
      redirect_uri: REDIRECT,
      resource: `${ORIGIN}/mcp`,
    }),
  });
  expect(tokens.status).toBe(200);
  const { access_token: accessToken } = await tokens.json<{ access_token: string }>();

  const claims = decodeJwt(accessToken);
  const company = await env.AUTH_DB.prepare("SELECT organizationId AS id FROM member").first<{ id: string }>();
  expect(claims.org_id).toBe(company?.id);
  expect(claims.scope).toBe("sales:read sales:write");
  expect((claims.exp ?? 0) - (claims.iat ?? 0)).toBe(900);

  const listed = await SELF.fetch(`${ORIGIN}/mcp`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${accessToken}`,
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} }),
  });
  expect(listed.status).toBe(200);
  expect(await listed.text()).toContain("list_orders");
});
