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

describe("learn-mcp-step-14 MCP Tasks backed by Workflows", () => {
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
        "INSERT OR IGNORE INTO organization (id, name, slug, createdAt) VALUES ('org-t1', 'T1 Co', 't1-co', ?1)",
      ).bind(now),
      env.AUTH_DB.prepare(
        "INSERT OR IGNORE INTO organization (id, name, slug, createdAt) VALUES ('org-t2', 'T2 Co', 't2-co', ?1)",
      ).bind(now),
      env.AUTH_DB.prepare(
        "INSERT OR IGNORE INTO user (id, name, email, emailVerified, createdAt, updatedAt) VALUES ('u-t1', 'T1', 't1@co.pk', 1, ?1, ?1)",
      ).bind(now),
      env.AUTH_DB.prepare(
        "INSERT OR IGNORE INTO user (id, name, email, emailVerified, createdAt, updatedAt) VALUES ('u-t2', 'T2', 't2@co.pk', 1, ?1, ?1)",
      ).bind(now),
      env.AUTH_DB.prepare(
        "INSERT OR IGNORE INTO member (id, organizationId, userId, role, createdAt) VALUES ('mt1', 'org-t1', 'u-t1', 'admin', ?1)",
      ).bind(now),
      env.AUTH_DB.prepare(
        "INSERT OR IGNORE INTO member (id, organizationId, userId, role, createdAt) VALUES ('mt2', 'org-t2', 'u-t2', 'admin', ?1)",
      ).bind(now),
      env.AUTH_DB.prepare(
        "INSERT OR IGNORE INTO oauthAccessToken (id, token, clientId, userId, referenceId, expiresAt, createdAt, scopes) VALUES ('tt1', 'tok-t-1', 'c1', 'u-t1', 'org-t1', ?1, ?2, 'openid')",
      ).bind(future, now),
      env.AUTH_DB.prepare(
        "INSERT OR IGNORE INTO oauthAccessToken (id, token, clientId, userId, referenceId, expiresAt, createdAt, scopes) VALUES ('tt2', 'tok-t-2', 'c1', 'u-t2', 'org-t2', ?1, ?2, 'openid')",
      ).bind(future, now),
    ]);
  });

  it("creates, polls, isolates, and cancels a task", async () => {
    const created = await callMcp("tok-t-1", 1, "tools/call", {
      name: "generate_sales_report",
      arguments: { year: 2026, fullHistory: false },
    });
    const taskId = created.result.structuredContent.taskId as string;
    expect(taskId).toMatch(/^RPT-/);

    const status = await callMcp("tok-t-1", 2, "tools/call", {
      name: "get_task_status",
      arguments: { taskId },
    });
    expect(status.result.isError).not.toBe(true);

    // Company 2 cannot see Company 1's task
    const cross = await callMcp("tok-t-2", 3, "tools/call", {
      name: "get_task_status",
      arguments: { taskId },
    });
    expect(cross.result.isError).toBe(true);

    const cancelled = await confirmTwice(
      (args) => callMcp("tok-t-1", 4, "tools/call", { name: "cancel_task", arguments: args }),
      { taskId },
    );
    expect(cancelled.result.structuredContent.status).toBe("cancelled");
  });
});
