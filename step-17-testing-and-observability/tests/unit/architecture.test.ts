// Rule 5 of ARCHITECTURE.md, checked on the tools a client really gets. The
// search in scripts/check-architecture.sh can't see a field that reaches a
// schema through a variable or a shared piece; this can.
import { env } from "cloudflare:test";
import { createMcpHandler } from "agents/mcp/server";
import { expect, it } from "vitest";
import { createDeterministicTestEmbedder } from "../../src/embeddings.js";
import { createAppsServer } from "../../src/index.js";
import { ORIGIN } from "../helpers.js";

const IDENTITY = /^(org|organi[sz]ation|company|tenant|user|member|actor)(_?id)?$/i;

/** Every property name in a JSON Schema, however deeply it is nested. */
function propertyNames(schema: unknown): string[] {
  if (!schema || typeof schema !== "object") return [];
  const { properties } = schema as { properties?: object };
  return [...Object.keys(properties ?? {}), ...Object.values(schema).flatMap(propertyNames)];
}

it("takes no company or user ID in any tool, except the person remove_member removes", async () => {
  const handler = createMcpHandler(() =>
    createAppsServer(
      env,
      { orgId: "org-a", userId: "u-a", role: "admin", tier: "shared" },
      { runInTenantTransaction: () => Promise.reject(new Error("not used")) },
      createDeterministicTestEmbedder(),
    ),
  );
  const response = await handler.fetch(
    new Request(`${ORIGIN}/mcp`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} }),
    }),
    { authInfo: { token: "x", clientId: "c", scopes: ["sales:read"] } },
  );
  const raw = await response.text();
  const data = raw.split("\n").find((line) => line.startsWith("data: "));
  const { tools } = JSON.parse(data ? data.slice("data: ".length) : raw).result as {
    tools: Array<{ name: string; inputSchema: unknown }>;
  };
  expect(tools.length).toBeGreaterThan(20);
  const found = tools.flatMap(({ name, inputSchema }) =>
    propertyNames(inputSchema).filter((field) => IDENTITY.test(field)).map((field) => `${name}.${field}`),
  );
  expect(found).toEqual(["remove_member.userId"]);
});
