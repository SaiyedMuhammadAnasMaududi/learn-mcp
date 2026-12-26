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

describe("learn-mcp-step-10 Skills over MCP (shared + per-company)", () => {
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
        "INSERT OR IGNORE INTO organization (id, name, slug, createdAt) VALUES ('org-a', 'Alpha', 'alpha', ?1)",
      ).bind(now),
      env.AUTH_DB.prepare(
        "INSERT OR IGNORE INTO organization (id, name, slug, createdAt) VALUES ('org-b', 'Beta', 'beta', ?1)",
      ).bind(now),
      env.AUTH_DB.prepare(
        "INSERT OR IGNORE INTO user (id, name, email, emailVerified, createdAt, updatedAt) VALUES ('u-a', 'Alice', 'alice@a.pk', 1, ?1, ?1)",
      ).bind(now),
      env.AUTH_DB.prepare(
        "INSERT OR IGNORE INTO user (id, name, email, emailVerified, createdAt, updatedAt) VALUES ('u-b', 'Bob', 'bob@b.pk', 1, ?1, ?1)",
      ).bind(now),
      env.AUTH_DB.prepare(
        "INSERT OR IGNORE INTO member (id, organizationId, userId, role, createdAt) VALUES ('ma', 'org-a', 'u-a', 'admin', ?1)",
      ).bind(now),
      env.AUTH_DB.prepare(
        "INSERT OR IGNORE INTO member (id, organizationId, userId, role, createdAt) VALUES ('mb', 'org-b', 'u-b', 'member', ?1)",
      ).bind(now),
      env.AUTH_DB.prepare(
        "INSERT OR IGNORE INTO oauthAccessToken (id, token, clientId, userId, referenceId, expiresAt, createdAt, scopes) VALUES ('ta', 'tok-a', 'c1', 'u-a', 'org-a', ?1, ?2, 'openid')",
      ).bind(future, now),
      env.AUTH_DB.prepare(
        "INSERT OR IGNORE INTO oauthAccessToken (id, token, clientId, userId, referenceId, expiresAt, createdAt, scopes) VALUES ('tb', 'tok-b', 'c1', 'u-b', 'org-b', ?1, ?2, 'openid')",
      ).bind(future, now),
    ]);
  });

  it("serves shared monthly-sales-review and per-company company-playbook skills", async () => {
    await confirmTwice(
      (args) => callMcp("tok-a", 1, "tools/call", { name: "update_company_playbook", arguments: args }),
      { monthlyTargetPkr: 999000 },
    );

    const listA = await callMcp("tok-a", 2, "skills/list");
    const urisA = (listA.result.skills as Array<{ uri: string }>).map(
      (s) => s.uri,
    );
    expect(urisA).toEqual(
      expect.arrayContaining([
        "skill://monthly-sales-review/SKILL.md",
        "skill://company-playbook/SKILL.md",
      ]),
    );

    const skillA = await callMcp("tok-a", 3, "resources/read", {
      uri: "skill://company-playbook/SKILL.md",
    });
    expect(skillA.result.contents[0].text).toContain("999000");

    // Org B sees its own default target, not Org A's 999000
    const skillB = await callMcp("tok-b", 4, "resources/read", {
      uri: "skill://company-playbook/SKILL.md",
    });
    expect(skillB.result.contents[0].text).not.toContain("999000");
    expect(skillB.result.contents[0].text).toContain("500000");

    // Member in Org B cannot update playbook
    const memberUpdate = await callMcp("tok-b", 5, "tools/call", {
      name: "update_company_playbook",
      arguments: { monthlyTargetPkr: 12345 },
    });
    expect(memberUpdate.result.isError).toBe(true);
  });
});
