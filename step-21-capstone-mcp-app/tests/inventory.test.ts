import { env, SELF } from "cloudflare:test";
import { beforeAll, describe, expect, it } from "vitest";
import schemaSql from "../migrations/0001_better_auth.sql?raw";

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
  expect(response.status).toBe(200);
  const ct = response.headers.get("content-type") ?? "";
  const raw = await response.text();
  if (ct.includes("text/event-stream")) {
    const line = raw.split("\n").find((l: string) => l.startsWith("data: "));
    return JSON.parse((line ?? "").slice("data: ".length));
  }
  return JSON.parse(raw);
}

describe("learn-mcp-step-21 Stockroom Inventory capstone", () => {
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
        "INSERT OR IGNORE INTO organization (id, name, slug, createdAt) VALUES ('org-inv1', 'Inv Co 1', 'inv1', ?1)",
      ).bind(now),
      env.AUTH_DB.prepare(
        "INSERT OR IGNORE INTO user (id, name, email, emailVerified, createdAt, updatedAt) VALUES ('u-inv-staff', 'Staff', 'staff@inv.pk', 1, ?1, ?1)",
      ).bind(now),
      env.AUTH_DB.prepare(
        "INSERT OR IGNORE INTO user (id, name, email, emailVerified, createdAt, updatedAt) VALUES ('u-inv-mgr', 'Manager', 'mgr@inv.pk', 1, ?1, ?1)",
      ).bind(now),
      env.AUTH_DB.prepare(
        "INSERT OR IGNORE INTO member (id, organizationId, userId, role, createdAt) VALUES ('mi1', 'org-inv1', 'u-inv-staff', 'member', ?1)",
      ).bind(now),
      env.AUTH_DB.prepare(
        "INSERT OR IGNORE INTO member (id, organizationId, userId, role, createdAt) VALUES ('mi2', 'org-inv1', 'u-inv-mgr', 'admin', ?1)",
      ).bind(now),
      env.AUTH_DB.prepare(
        "INSERT OR IGNORE INTO oauthAccessToken (id, token, clientId, userId, referenceId, expiresAt, createdAt, scopes) VALUES ('ti1', 'tok-inv-staff', 'c1', 'u-inv-staff', 'org-inv1', ?1, ?2, 'openid')",
      ).bind(future, now),
      env.AUTH_DB.prepare(
        "INSERT OR IGNORE INTO oauthAccessToken (id, token, clientId, userId, referenceId, expiresAt, createdAt, scopes) VALUES ('ti2', 'tok-inv-mgr', 'c1', 'u-inv-mgr', 'org-inv1', ?1, ?2, 'openid')",
      ).bind(future, now),
    ]);
  });

  it("serves Stockroom Inventory ui:// widgets, skills, PO drafts, and role checks", async () => {
    const resList = await callMcp("tok-inv-staff", 1, "resources/list");
    const uris = (resList.result.resources as Array<{ uri: string }>).map(
      (r) => r.uri,
    );
    expect(uris).toEqual(
      expect.arrayContaining([
        "ui://stockroom-inventory/stock-table.html",
        "ui://stockroom-inventory/reorder-form.html",
      ]),
    );

    const skillsList = await callMcp("tok-inv-staff", 2, "skills/list");
    const skillUris = (skillsList.result.skills as Array<{ uri: string }>).map(
      (s) => s.uri,
    );
    expect(skillUris).toEqual(
      expect.arrayContaining([
        "skill://weekly-reorder-review/SKILL.md",
        "skill://inventory-playbook/SKILL.md",
      ]),
    );

    const draftRes = await callMcp("tok-inv-staff", 3, "tools/call", {
      name: "add_po_draft_item",
      arguments: { supplierId: "sup-1", productId: "prod-rice", quantity: 25 },
    });
    expect(draftRes.result.structuredContent.draft.items).toHaveLength(1);

    // Staff cannot approve POs
    const staffApprove = await callMcp("tok-inv-staff", 4, "tools/call", {
      name: "approve_purchase_order",
      arguments: { poId: "PO-1" },
    });
    expect(staffApprove.result.isError).toBe(true);
  });

  it("rejects a token whose company the user doesn't belong to", async () => {
    await env.AUTH_DB.prepare(
      "INSERT OR IGNORE INTO oauthAccessToken (id, token, clientId, userId, referenceId, expiresAt, createdAt, scopes) VALUES ('ti3', 'tok-inv-wrong-org', 'c1', 'u-inv-staff', 'org-not-mine', ?1, ?2, 'openid')",
    ).bind(new Date(Date.now() + 3600_000).toISOString(), new Date().toISOString()).run();
    const res = await SELF.fetch("https://example.com/mcp", {
      method: "POST",
      headers: {
        Authorization: "Bearer tok-inv-wrong-org",
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 9, method: "tools/list", params: {} }),
    });
    expect(res.status).toBe(401);
  });
});
