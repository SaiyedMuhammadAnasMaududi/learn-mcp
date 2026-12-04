import { env, SELF } from "cloudflare:test";
import { beforeAll, describe, expect, it } from "vitest";
import schemaSql from "../migrations/0001_better_auth.sql?raw";

interface JsonRpcResponse {
  jsonrpc: "2.0";
  id: number | string | null;
  result?: Record<string, unknown>;
  error?: { code: number; message: string };
}

async function callMcp(
  token: string,
  id: number,
  method: string,
  params?: Record<string, unknown>,
): Promise<JsonRpcResponse> {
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
  const contentType = response.headers.get("content-type") ?? "";
  const raw = await response.text();

  if (contentType.includes("text/event-stream")) {
    const dataLine = raw
      .split("\n")
      .find((line: string) => line.startsWith("data: "));
    if (!dataLine) {
      throw new Error(`Missing SSE data line: ${raw}`);
    }
    return JSON.parse(dataLine.slice("data: ".length)) as JsonRpcResponse;
  }

  return JSON.parse(raw) as JsonRpcResponse;
}

describe("learn-mcp-step-04 OAuth, orgs, and per-user isolation", () => {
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
        "INSERT INTO organization (id, name, slug, createdAt) VALUES (?1, ?2, ?3, ?4)",
      ).bind("org-1", "Karachi Foods", "karachi-foods", now),
      env.AUTH_DB.prepare(
        "INSERT INTO user (id, name, email, emailVerified, createdAt, updatedAt) VALUES (?1, ?2, ?3, 1, ?4, ?4)",
      ).bind("user-admin", "Ali Admin", "ali@karachifoods.pk", now),
      env.AUTH_DB.prepare(
        "INSERT INTO user (id, name, email, emailVerified, createdAt, updatedAt) VALUES (?1, ?2, ?3, 1, ?4, ?4)",
      ).bind("user-member", "Sara Member", "sara@karachifoods.pk", now),
      env.AUTH_DB.prepare(
        "INSERT INTO member (id, organizationId, userId, role, createdAt) VALUES (?1, ?2, ?3, ?4, ?5)",
      ).bind("mem-1", "org-1", "user-admin", "admin", now),
      env.AUTH_DB.prepare(
        "INSERT INTO member (id, organizationId, userId, role, createdAt) VALUES (?1, ?2, ?3, ?4, ?5)",
      ).bind("mem-2", "org-1", "user-member", "member", now),
      env.AUTH_DB.prepare(
        "INSERT INTO oauthAccessToken (id, token, clientId, userId, referenceId, expiresAt, createdAt, scopes) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
      ).bind(
        "tok-admin",
        "token-admin-123",
        "client-1",
        "user-admin",
        "org-1",
        future,
        now,
        "openid profile",
      ),
      env.AUTH_DB.prepare(
        "INSERT INTO oauthAccessToken (id, token, clientId, userId, referenceId, expiresAt, createdAt, scopes) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
      ).bind(
        "tok-member",
        "token-member-456",
        "client-1",
        "user-member",
        "org-1",
        future,
        now,
        "openid profile",
      ),
    ]);
  });

  it("rejects unauthenticated /mcp requests with 401 and discovery metadata", async () => {
    const res = await SELF.fetch("https://example.com/mcp", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
    });
    expect(res.status).toBe(401);
    expect(res.headers.get("WWW-Authenticate")).toContain(
      "/.well-known/oauth-protected-resource",
    );

    const meta = await SELF.fetch(
      "https://example.com/.well-known/oauth-protected-resource",
    );
    expect(meta.status).toBe(200);
    const json = (await meta.json()) as { resource: string };
    expect(json.resource).toBe("https://example.com/mcp");
  });

  it("isolates notes per user and enforces admin role on list_company_members", async () => {
    const created = await callMcp("token-admin-123", 1, "tools/call", {
      name: "create_note",
      arguments: {
        accountName: "Private Account",
        category: "pricing",
        body: "Admin-only note",
      },
    });
    const noteId = (
      created.result?.structuredContent as { note: { id: string } }
    ).note.id;

    // Member cannot see admin's note
    const memberList = await callMcp("token-member-456", 2, "tools/call", {
      name: "list_notes",
      arguments: {},
    });
    expect(
      (memberList.result?.structuredContent as { count: number }).count,
    ).toBe(0);

    const memberGet = await callMcp("token-member-456", 3, "tools/call", {
      name: "get_note",
      arguments: { id: noteId },
    });
    expect(memberGet.result?.isError).toBe(true);

    // Member gets 403-style error on admin tool
    const memberAdminCall = await callMcp("token-member-456", 4, "tools/call", {
      name: "list_company_members",
      arguments: {},
    });
    expect(memberAdminCall.result?.isError).toBe(true);
    expect(
      (memberAdminCall.result?.content as Array<{ text: string }>)[0]?.text,
    ).toContain("403");

    // Admin succeeds
    const adminCall = await callMcp("token-admin-123", 5, "tools/call", {
      name: "list_company_members",
      arguments: {},
    });
    expect(adminCall.result?.isError).not.toBe(true);
    const members = (
      adminCall.result?.structuredContent as {
        members: Array<{ email: string }>;
      }
    ).members;
    expect(members.length).toBe(2);
  });
});
