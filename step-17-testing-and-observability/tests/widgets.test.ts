import { env, SELF } from "cloudflare:test";
import { beforeAll, describe, expect, it } from "vitest";
import { bearer, schemaSql } from "./helpers.js";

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

describe("learn-mcp-step-09 MCP Apps ui:// resources and linked tools", () => {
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
        "INSERT OR IGNORE INTO organization (id, name, slug, createdAt) VALUES ('org-ui', 'UI Co', 'ui-co', ?1)",
      ).bind(now),
      env.AUTH_DB.prepare(
        "INSERT OR IGNORE INTO user (id, name, email, emailVerified, createdAt, updatedAt) VALUES ('u-ui', 'UI User', 'ui@co.pk', 1, ?1, ?1)",
      ).bind(now),
      env.AUTH_DB.prepare(
        "INSERT OR IGNORE INTO member (id, organizationId, userId, role, createdAt) VALUES ('m-ui', 'org-ui', 'u-ui', 'admin', ?1)",
      ).bind(now),
      env.AUTH_DB.prepare(
        "INSERT OR IGNORE INTO oauthAccessToken (id, token, clientId, userId, referenceId, expiresAt, createdAt, scopes) VALUES ('t-ui', 'tok-ui', 'c1', 'u-ui', 'org-ui', ?1, ?2, 'openid')",
      ).bind(future, now),
    ]);
  });

  it("serves all four bundled React ui:// resources with mcp-app MIME type", async () => {
    const listed = await callMcp("tok-ui", 1, "resources/list");
    const uris = (listed.result.resources as Array<{ uri: string }>).map(
      (r) => r.uri,
    );
    expect(uris).toEqual(
      expect.arrayContaining([
        "ui://stockroom/orders-table.html",
        "ui://stockroom/sales-chart.html",
        "ui://stockroom/order-form.html",
        "ui://stockroom/task-status.html",
      ]),
    );

    for (const uri of uris.filter((u) => u.startsWith("ui://"))) {
      const read = await callMcp("tok-ui", 2, "resources/read", { uri });
      expect(read.result.contents[0].mimeType).toBe("text/html;profile=mcp-app");
      expect(read.result.contents[0].text).toContain("<!doctype html>");
    }
  });

  it("links list_orders, get_sales_summary, and open_order_form to their ui:// resources", async () => {
    const listed = await callMcp("tok-ui", 3, "tools/list");
    const tools = new Map(
      (
        listed.result.tools as Array<{
          name: string;
          _meta?: { ui?: { resourceUri?: string } };
        }>
      ).map((t) => [t.name, t]),
    );

    expect(tools.get("list_orders")?._meta?.ui?.resourceUri).toBe(
      "ui://stockroom/orders-table.html",
    );
    expect(tools.get("get_sales_summary")?._meta?.ui?.resourceUri).toBe(
      "ui://stockroom/sales-chart.html",
    );
    expect(tools.get("open_order_form")?._meta?.ui?.resourceUri).toBe(
      "ui://stockroom/order-form.html",
    );
  });
});
