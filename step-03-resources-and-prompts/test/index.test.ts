import { SELF } from "cloudflare:test";
import { describe, expect, it } from "vitest";

interface JsonRpcResponse {
  jsonrpc: "2.0";
  id: number | string | null;
  result?: Record<string, unknown>;
  error?: { code: number; message: string };
}

async function callMcp(
  id: number,
  method: string,
  params?: Record<string, unknown>,
): Promise<JsonRpcResponse> {
  const response = await SELF.fetch("https://example.com/mcp", {
    method: "POST",
    headers: {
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

describe("learn-mcp-step-03 resources and prompts", () => {
  it("lists and reads notes via note://{id} resources", async () => {
    const created = await callMcp(1, "tools/call", {
      name: "create_note",
      arguments: {
        accountName: "Lahore Grocers",
        category: "follow_up",
        body: "Send Q1 wholesale catalog on Monday.",
        tags: ["q1", "wholesale"],
      },
    });
    const note = (created.result?.structuredContent as { note: { id: string } })
      .note;

    const listed = await callMcp(2, "resources/list");
    const resources = (
      listed.result?.resources as Array<{ uri: string; name: string }>
    ) ?? [];
    expect(resources.some((r) => r.uri === `note://${note.id}`)).toBe(true);

    const read = await callMcp(3, "resources/read", {
      uri: `note://${note.id}`,
    });
    const contents = read.result?.contents as Array<{ text: string }>;
    expect(contents[0]?.text).toContain("Lahore Grocers");
    expect(contents[0]?.text).toContain("Send Q1 wholesale catalog");
  });

  it("exposes the summarize_notes prompt with optional tag", async () => {
    const listed = await callMcp(4, "prompts/list");
    const prompts = (listed.result?.prompts as Array<{ name: string }>) ?? [];
    expect(prompts.some((p) => p.name === "summarize_notes")).toBe(true);

    const withTag = await callMcp(5, "prompts/get", {
      name: "summarize_notes",
      arguments: { tag: "vip" },
    });
    const messages = withTag.result?.messages as Array<{
      content: { text: string };
    }>;
    expect(messages[0]?.content.text).toContain('tag="vip"');
  });
});
