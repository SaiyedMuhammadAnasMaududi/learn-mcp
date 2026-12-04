import { env, SELF } from "cloudflare:test";
import { beforeAll, describe, expect, it } from "vitest";
import schemaSql from "../../migrations/0001_better_auth.sql?raw";
import { tenantKey, tenantObjectName } from "../../src/tenant.js";
import { callConfirmed } from "../confirm-helper.js";

async function callMcp(
  token: string,
  id: number,
  method: string,
  params?: Record<string, unknown>,
) {
  const response = await SELF.fetch("https://example.com/mcp", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id,
      method,
      params: params ?? {},
    }),
  });
  return response;
}

async function parseMcp(res: Response) {
  const ct = res.headers.get("content-type") ?? "";
  const raw = await res.text();
  if (ct.includes("text/event-stream")) {
    const line = raw.split("\n").find((l: string) => l.startsWith("data: "));
    return JSON.parse((line ?? "").slice("data: ".length));
  }
  return JSON.parse(raw);
}

describe("learn-mcp-step-07 cross-tenant isolation suite", () => {
  const now = new Date().toISOString();
  const future = new Date(Date.now() + 3600_000).toISOString();

  beforeAll(async () => {
    const statements = schemaSql
      .split(";")
      .map((s: string) => s.trim())
      .filter(Boolean);
    for (const stmt of statements) {
      await env.AUTH_DB.prepare(stmt).run();
    }

    await env.AUTH_DB.batch([
      env.AUTH_DB.prepare(
        "INSERT INTO organization (id, name, slug, metadata, createdAt) VALUES (?1, ?2, ?3, ?4, ?5)",
      ).bind("org-shared", "Shared Co", "shared-co", '{"tier":"shared"}', now),
      env.AUTH_DB.prepare(
        "INSERT INTO organization (id, name, slug, metadata, createdAt) VALUES (?1, ?2, ?3, ?4, ?5)",
      ).bind(
        "org-ent",
        "Enterprise Co",
        "enterprise-co",
        '{"tier":"enterprise"}',
        now,
      ),
      env.AUTH_DB.prepare(
        "INSERT INTO user (id, name, email, emailVerified, createdAt, updatedAt) VALUES (?1, ?2, ?3, 1, ?4, ?4)",
      ).bind("u-shared-admin", "Ali", "ali@shared.pk", now),
      env.AUTH_DB.prepare(
        "INSERT INTO user (id, name, email, emailVerified, createdAt, updatedAt) VALUES (?1, ?2, ?3, 1, ?4, ?4)",
      ).bind("u-shared-member", "Zara", "zara@shared.pk", now),
      env.AUTH_DB.prepare(
        "INSERT INTO user (id, name, email, emailVerified, createdAt, updatedAt) VALUES (?1, ?2, ?3, 1, ?4, ?4)",
      ).bind("u-ent-admin", "Omar", "omar@enterprise.pk", now),
      env.AUTH_DB.prepare(
        "INSERT INTO member (id, organizationId, userId, role, createdAt) VALUES (?1, ?2, ?3, ?4, ?5)",
      ).bind("m1", "org-shared", "u-shared-admin", "admin", now),
      env.AUTH_DB.prepare(
        "INSERT INTO member (id, organizationId, userId, role, createdAt) VALUES (?1, ?2, ?3, ?4, ?5)",
      ).bind("m2", "org-shared", "u-shared-member", "member", now),
      env.AUTH_DB.prepare(
        "INSERT INTO member (id, organizationId, userId, role, createdAt) VALUES (?1, ?2, ?3, ?4, ?5)",
      ).bind("m3", "org-ent", "u-ent-admin", "admin", now),
      env.AUTH_DB.prepare(
        "INSERT INTO oauthAccessToken (id, token, clientId, userId, referenceId, expiresAt, createdAt, scopes) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
      ).bind(
        "t1",
        "tok-shared-admin",
        "c1",
        "u-shared-admin",
        "org-shared",
        future,
        now,
        "openid",
      ),
      env.AUTH_DB.prepare(
        "INSERT INTO oauthAccessToken (id, token, clientId, userId, referenceId, expiresAt, createdAt, scopes) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
      ).bind(
        "t2",
        "tok-shared-member",
        "c1",
        "u-shared-member",
        "org-shared",
        future,
        now,
        "openid",
      ),
      env.AUTH_DB.prepare(
        "INSERT INTO oauthAccessToken (id, token, clientId, userId, referenceId, expiresAt, createdAt, scopes) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
      ).bind(
        "t3",
        "tok-ent-admin",
        "c1",
        "u-ent-admin",
        "org-ent",
        future,
        now,
        "openid",
      ),
      // Forged token trying to access org-ent as u-shared-admin
      env.AUTH_DB.prepare(
        "INSERT INTO oauthAccessToken (id, token, clientId, userId, referenceId, expiresAt, createdAt, scopes) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
      ).bind(
        "t4",
        "tok-cross-org-attempt",
        "c1",
        "u-shared-admin",
        "org-ent",
        future,
        now,
        "openid",
      ),
    ]);
  });

  it("prefixes KV keys and Durable Object names with orgId", () => {
    expect(tenantKey("org-shared", "settings")).toBe("org:org-shared:settings");
    expect(tenantObjectName("org-shared", "u-1")).toBe(
      "org:org-shared:user:u-1",
    );
  });

  it("blocks switching to a company the user does not belong to", async () => {
    const res = await callMcp("tok-cross-org-attempt", 1, "tools/list");
    expect(res.status).toBe(401);
  });

  it("isolates KV settings between shared and enterprise companies and blocks member updates", async () => {
    const updateShared = await parseMcp(
      await callMcp("tok-shared-admin", 2, "tools/call", {
        name: "update_company_settings",
        arguments: { currency: "USD" },
      }),
    );
    expect(updateShared.result?.isError).not.toBe(true);

    const entSettings = await parseMcp(
      await callMcp("tok-ent-admin", 3, "tools/call", {
        name: "get_company_settings",
        arguments: {},
      }),
    );
    expect(entSettings.result?.structuredContent?.settings?.currency).toBe(
      "PKR",
    );

    const memberUpdate = await parseMcp(
      await callMcp("tok-shared-member", 4, "tools/call", {
        name: "update_company_settings",
        arguments: { currency: "EUR" },
      }),
    );
    expect(memberUpdate.result?.isError).toBe(true);
  });

  it("revokes access immediately on the next call after remove_member", async () => {
    // remove_member is destructive, so it needs a confirmed second call.
    const removed = await callConfirmed(
      (t, i, m, p) => callMcp(t, i, m, p).then(parseMcp),
      "tok-shared-admin",
      5,
      "remove_member",
      { userId: "u-shared-member" },
    );
    expect(removed.result?.isError).not.toBe(true);

    const afterRemoval = await callMcp("tok-shared-member", 6, "tools/list");
    expect(afterRemoval.status).toBe(401);
  });
});
