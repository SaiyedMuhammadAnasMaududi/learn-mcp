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

describe("learn-mcp-step-13 Cloudflare Workflows", () => {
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
        "INSERT OR IGNORE INTO organization (id, name, slug, createdAt) VALUES ('org-wf1', 'WF1 Co', 'wf1-co', ?1)",
      ).bind(now),
      env.AUTH_DB.prepare(
        "INSERT OR IGNORE INTO organization (id, name, slug, createdAt) VALUES ('org-wf2', 'WF2 Co', 'wf2-co', ?1)",
      ).bind(now),
      env.AUTH_DB.prepare(
        "INSERT OR IGNORE INTO user (id, name, email, emailVerified, createdAt, updatedAt) VALUES ('u-wf1', 'WF1 Admin', 'wf1@co.pk', 1, ?1, ?1)",
      ).bind(now),
      env.AUTH_DB.prepare(
        "INSERT OR IGNORE INTO user (id, name, email, emailVerified, createdAt, updatedAt) VALUES ('u-wf2', 'WF2 Member', 'wf2@co.pk', 1, ?1, ?1)",
      ).bind(now),
      env.AUTH_DB.prepare(
        "INSERT OR IGNORE INTO member (id, organizationId, userId, role, createdAt) VALUES ('mw1', 'org-wf1', 'u-wf1', 'admin', ?1)",
      ).bind(now),
      env.AUTH_DB.prepare(
        "INSERT OR IGNORE INTO member (id, organizationId, userId, role, createdAt) VALUES ('mw2', 'org-wf2', 'u-wf2', 'member', ?1)",
      ).bind(now),
      env.AUTH_DB.prepare(
        "INSERT OR IGNORE INTO oauthAccessToken (id, token, clientId, userId, referenceId, expiresAt, createdAt, scopes) VALUES ('tw1', 'tok-wf-1', 'c1', 'u-wf1', 'org-wf1', ?1, ?2, 'openid')",
      ).bind(future, now),
      env.AUTH_DB.prepare(
        "INSERT OR IGNORE INTO oauthAccessToken (id, token, clientId, userId, referenceId, expiresAt, createdAt, scopes) VALUES ('tw2', 'tok-wf-2', 'c1', 'u-wf2', 'org-wf2', ?1, ?2, 'openid')",
      ).bind(future, now),
    ]);
  });

  it("starts a SalesReportWorkflow, checks status, and blocks cross-tenant access", async () => {
    const started = await callMcp("tok-wf-1", 1, "tools/call", {
      name: "start_sales_report",
      arguments: { year: 2026 },
    });
    const runId = started.result.structuredContent.runId as string;
    expect(runId).toMatch(/^RPT-/);

    const status = await callMcp("tok-wf-1", 2, "tools/call", {
      name: "get_report_status",
      arguments: { runId },
    });
    expect(status.result.isError).not.toBe(true);
    expect(status.result.structuredContent.runId).toBe(runId);

    // Another company cannot read or approve this runId
    const otherStatus = await callMcp("tok-wf-2", 3, "tools/call", {
      name: "get_report_status",
      arguments: { runId },
    });
    expect(otherStatus.result.isError).toBe(true);
  });
});
