import { env, SELF } from "cloudflare:test";
import { beforeAll, describe, expect, it } from "vitest";
import schemaSql from "../migrations/0001_better_auth.sql?raw";
import { deliverEventMessage } from "../src/events.js";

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

describe("learn-mcp-step-16-v2 Events extension & deduplication", () => {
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
        "INSERT OR IGNORE INTO organization (id, name, slug, createdAt) VALUES ('org-ev', 'EV Co', 'ev-co', ?1)",
      ).bind(now),
      env.AUTH_DB.prepare(
        "INSERT OR IGNORE INTO user (id, name, email, emailVerified, createdAt, updatedAt) VALUES ('u-ev', 'EV User', 'ev@co.pk', 1, ?1, ?1)",
      ).bind(now),
      env.AUTH_DB.prepare(
        "INSERT OR IGNORE INTO member (id, organizationId, userId, role, createdAt) VALUES ('mev', 'org-ev', 'u-ev', 'admin', ?1)",
      ).bind(now),
      env.AUTH_DB.prepare(
        "INSERT OR IGNORE INTO oauthAccessToken (id, token, clientId, userId, referenceId, expiresAt, createdAt, scopes) VALUES ('tev', 'tok-ev', 'c1', 'u-ev', 'org-ev', ?1, ?2, 'openid')",
      ).bind(future, now),
    ]);
  });

  it("subscribes, delivers events once (deduplicating retries), and lists recent events", async () => {
    await callMcp("tok-ev", 1, "tools/call", {
      name: "subscribe_events",
      arguments: { types: ["order.created", "sales.threshold_reached"] },
    });

    const msg = {
      envelope: {
        orgId: "org-ev",
        userId: "u-ev",
        requestId: "req-ev",
        tier: "shared" as const,
      },
      event: {
        id: "evt-unique-1",
        type: "order.created" as const,
        orgId: "org-ev",
        createdAt: now,
        payload: { orderId: "ORD-1", totalCents: 25000 },
      },
    };

    const first = await deliverEventMessage(env, msg);
    expect(first).toEqual({ delivered: true, deduplicated: false });

    const duplicate = await deliverEventMessage(env, msg);
    expect(duplicate).toEqual({ delivered: true, deduplicated: true });

    const recent = await callMcp("tok-ev", 2, "tools/call", {
      name: "list_recent_events",
      arguments: {},
    });
    expect(recent.result.structuredContent.events).toHaveLength(1);
  });
});
