import type { McpServer } from "@modelcontextprotocol/server";

// Claude passes only a tool's text content to the model; ChatGPT also reads
// structuredContent. The MCP spec says a tool that returns structuredContent
// SHOULD also return it serialized as JSON text, for clients like Claude.
// Without it, Claude only sees our one-line summaries ("Found 5 orders") and
// cannot answer questions about the rows. This wraps registerTool once, so
// every tool (and every MCP Apps tool, which registers through it) does this.

/** Cap the JSON copy so a large result never floods the model's context. */
const MAX_JSON_CHARS = 12_000;

interface ToolResultLike {
  content?: Array<{ type: string; text?: string }>;
  structuredContent?: unknown;
  isError?: boolean;
}

function withJsonText(result: unknown): unknown {
  if (!result || typeof result !== "object") return result;
  const r = result as ToolResultLike;
  if (r.isError || r.structuredContent === undefined || !Array.isArray(r.content)) return result;
  let json = JSON.stringify(r.structuredContent);
  if (json.length > MAX_JSON_CHARS) {
    json = `${json.slice(0, MAX_JSON_CHARS)}… (truncated; ask for a smaller page)`;
  }
  return { ...r, content: [...r.content, { type: "text", text: json }] };
}

export function includeStructuredContentAsText(server: McpServer): void {
  // The SDK's registerTool has several generic overloads; we only wrap the
  // callback (always the last argument) and pass everything else through.
  const target = server as unknown as { registerTool: (...args: unknown[]) => unknown };
  const original = target.registerTool.bind(server);
  target.registerTool = (...args: unknown[]) => {
    const last = args.length - 1;
    const handler = args[last];
    if (typeof handler === "function") {
      args[last] = async (...callArgs: unknown[]) =>
        withJsonText(await (handler as (...a: unknown[]) => unknown)(...callArgs));
    }
    return original(...args);
  };
}
