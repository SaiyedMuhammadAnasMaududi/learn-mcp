import { SELF } from "cloudflare:test";
import { describe, expect, it } from "vitest";

interface JsonRpcResponse {
  jsonrpc: "2.0";
  id: number | string | null;
  result?: {
    tools?: Array<{
      name: string;
      annotations?: {
        readOnlyHint?: boolean;
        destructiveHint?: boolean;
      };
    }>;
    content?: Array<{ type: string; text?: string }>;
    structuredContent?: Record<string, unknown>;
    isError?: boolean;
  };
  error?: {
    code: number;
    message: string;
  };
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

describe("learn-mcp-step-02 notes tools", () => {
  it("exposes all four notes tools with accurate annotations", async () => {
    const res = await callMcp(1, "tools/list");
    const tools = res.result?.tools ?? [];
    const byName = new Map(tools.map((t) => [t.name, t]));

    expect([...byName.keys()]).toEqual(
      expect.arrayContaining([
        "list_notes",
        "get_note",
        "create_note",
        "delete_note",
      ]),
    );
    expect(byName.get("list_notes")?.annotations?.readOnlyHint).toBe(true);
    expect(byName.get("get_note")?.annotations?.readOnlyHint).toBe(true);
    expect(byName.get("delete_note")?.annotations?.destructiveHint).toBe(true);
  });

  it("creates, lists, fetches, and deletes a note in Workers KV", async () => {
    const created = await callMcp(2, "tools/call", {
      name: "create_note",
      arguments: {
        accountName: "Karachi Foods",
        category: "pricing",
        body: "Called Ali; wants a price list on Friday.",
        tags: ["friday", "vip"],
      },
    });

    expect(created.result?.isError).not.toBe(true);
    const note = created.result?.structuredContent?.note as {
      id: string;
      accountName: string;
    };
    expect(note.accountName).toBe("Karachi Foods");

    const listed = await callMcp(3, "tools/call", {
      name: "list_notes",
      arguments: { category: "pricing", tag: "VIP" },
    });
    expect(listed.result?.structuredContent?.count).toBe(1);

    const fetched = await callMcp(4, "tools/call", {
      name: "get_note",
      arguments: { id: note.id },
    });
    expect(fetched.result?.isError).not.toBe(true);

    const deleted = await callMcp(5, "tools/call", {
      name: "delete_note",
      arguments: { id: note.id },
    });
    expect(deleted.result?.structuredContent).toEqual({
      deleted: true,
      id: note.id,
    });
  });

  it("returns a recoverable error when a note ID does not exist", async () => {
    const missing = await callMcp(6, "tools/call", {
      name: "get_note",
      arguments: { id: "00000000-0000-4000-8000-000000000000" },
    });

    expect(missing.result?.isError).toBe(true);
    expect(missing.result?.content?.[0]?.text).toContain("list_notes");
  });
});
