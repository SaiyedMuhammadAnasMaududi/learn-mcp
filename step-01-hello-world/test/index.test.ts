import { SELF } from "cloudflare:test";
import { describe, expect, it } from "vitest";

interface JsonRpcResponse {
  jsonrpc: "2.0";
  id: number | string | null;
  result?: {
    tools?: Array<{ name: string }>;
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
      throw new Error(`Missing SSE data line in response: ${raw}`);
    }
    return JSON.parse(dataLine.slice("data: ".length)) as JsonRpcResponse;
  }

  return JSON.parse(raw) as JsonRpcResponse;
}

describe("learn-mcp-step-01 stateless MCP server", () => {
  it("lists greet and get_time tools", async () => {
    const res = await callMcp(1, "tools/list");
    const names = res.result?.tools?.map((t) => t.name) ?? [];
    expect(names).toContain("greet");
    expect(names).toContain("get_time");
  });

  it("handles 20 concurrent greet calls without leaking state between requests", async () => {
    const names = Array.from({ length: 20 }, (_, i) => `User-${i + 1}`);

    const responses = await Promise.all(
      names.map((name, index) =>
        callMcp(index + 10, "tools/call", {
          name: "greet",
          arguments: { name },
        }),
      ),
    );

    responses.forEach((res, index) => {
      const expectedName = names[index];
      expect(res.error).toBeUndefined();
      expect(res.result?.isError).not.toBe(true);
      expect(res.result?.content?.[0]?.text).toContain(expectedName);
      expect(res.result?.structuredContent).toEqual({
        greeting: `Hello, ${expectedName}! Welcome to Stockroom's MCP server.`,
        name: expectedName,
      });
    });
  });

  it("returns formatted time for a valid timezone and a recoverable error for an invalid one", async () => {
    const valid = await callMcp(100, "tools/call", {
      name: "get_time",
      arguments: { timezone: "Asia/Karachi" },
    });
    expect(valid.result?.isError).not.toBe(true);
    expect(valid.result?.structuredContent?.timezone).toBe("Asia/Karachi");

    const invalid = await callMcp(101, "tools/call", {
      name: "get_time",
      arguments: { timezone: "Not/A_Timezone" },
    });
    expect(invalid.result?.isError).toBe(true);
    expect(invalid.result?.content?.[0]?.text).toContain("Invalid IANA timezone");
  });
});
