import { env, SELF } from "cloudflare:test";
import { beforeAll, describe, expect, it } from "vitest";
import { bearer, confirmTwice, schemaSql } from "./helpers.js";

async function callMcp(
  token: string,
  id: number,
  method: string,
  params?: Record<string, unknown>,
) {
  const response = await SELF.fetch("https://example.com/mcp", {
    method: "POST",
    headers: {
      Authorization: await bearer(token),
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
  expect(response.status).toBe(200);
  const ct = response.headers.get("content-type") ?? "";
  const raw = await response.text();
  if (ct.includes("text/event-stream")) {
    const line = raw.split("\n").find((l: string) => l.startsWith("data: "));
    return JSON.parse((line ?? "").slice("data: ".length));
  }
  return JSON.parse(raw);
}

describe("learn-mcp-step-11 UserState Durable Object", () => {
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
        "INSERT OR IGNORE INTO organization (id, name, slug, createdAt) VALUES ('org-do', 'DO Co', 'do-co', ?1)",
      ).bind(now),
      env.AUTH_DB.prepare(
        "INSERT OR IGNORE INTO user (id, name, email, emailVerified, createdAt, updatedAt) VALUES ('u-1', 'User 1', 'u1@do.pk', 1, ?1, ?1)",
      ).bind(now),
      env.AUTH_DB.prepare(
        "INSERT OR IGNORE INTO user (id, name, email, emailVerified, createdAt, updatedAt) VALUES ('u-2', 'User 2', 'u2@do.pk', 1, ?1, ?1)",
      ).bind(now),
      env.AUTH_DB.prepare(
        "INSERT OR IGNORE INTO member (id, organizationId, userId, role, createdAt) VALUES ('md1', 'org-do', 'u-1', 'admin', ?1)",
      ).bind(now),
      env.AUTH_DB.prepare(
        "INSERT OR IGNORE INTO member (id, organizationId, userId, role, createdAt) VALUES ('md2', 'org-do', 'u-2', 'member', ?1)",
      ).bind(now),
      env.AUTH_DB.prepare(
        "INSERT OR IGNORE INTO oauthAccessToken (id, token, clientId, userId, referenceId, expiresAt, createdAt, scopes) VALUES ('td1', 'tok-do-1', 'c1', 'u-1', 'org-do', ?1, ?2, 'openid')",
      ).bind(future, now),
      env.AUTH_DB.prepare(
        "INSERT OR IGNORE INTO oauthAccessToken (id, token, clientId, userId, referenceId, expiresAt, createdAt, scopes) VALUES ('td2', 'tok-do-2', 'c1', 'u-2', 'org-do', ?1, ?2, 'openid')",
      ).bind(future, now),
    ]);
  });

  it("isolates draft orders per user in UserState Durable Object", async () => {
    await callMcp("tok-do-1", 1, "tools/call", {
      name: "add_to_draft",
      arguments: {
        customerId: "cust-kf",
        productId: "prod-rice",
        quantity: 3,
      },
    });

    const draft1 = await callMcp("tok-do-1", 2, "tools/call", {
      name: "view_draft",
      arguments: {},
    });
    expect(draft1.result.structuredContent.draft.items).toHaveLength(1);

    // User 2 has their own isolated Durable Object and sees no draft
    const draft2 = await callMcp("tok-do-2", 3, "tools/call", {
      name: "view_draft",
      arguments: {},
    });
    expect(draft2.result.structuredContent.draft).toBeNull();

    await confirmTwice((args) =>
      callMcp("tok-do-1", 4, "tools/call", { name: "clear_draft", arguments: args }),
    );
    const cleared = await callMcp("tok-do-1", 5, "tools/call", {
      name: "view_draft",
      arguments: {},
    });
    expect(cleared.result.structuredContent.draft).toBeNull();
  });
});
