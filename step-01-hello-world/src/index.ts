import { McpServer } from "@modelcontextprotocol/server";
import { createMcpHandler } from "agents/mcp/server";
import { z } from "zod";

/**
 * Build a fresh McpServer instance per request so no state is ever shared
 * across requests or isolates (MCP 2026-07-28 stateless spec).
 */
function createServer(): McpServer {
  const server = new McpServer({
    name: "learn-mcp-step-01",
    version: "0.1.0",
  });

  server.registerTool(
    "greet",
    {
      title: "Greet User",
      description:
        "Return a friendly greeting for the given person's name. Use this when the user asks to greet someone or test the Stockroom MCP connection.",
      inputSchema: z.object({
        name: z
          .string()
          .trim()
          .min(1, "Name cannot be empty.")
          .max(100, "Name must be 100 characters or fewer.")
          .describe("The person's name to greet."),
      }),
      outputSchema: z.object({
        greeting: z.string(),
        name: z.string(),
      }),
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async ({ name }) => {
      const greeting = `Hello, ${name}! Welcome to Stockroom's MCP server.`;
      return {
        content: [{ type: "text", text: greeting }],
        structuredContent: { greeting, name },
      };
    },
  );

  server.registerTool(
    "get_time",
    {
      title: "Get Current Time",
      description:
        "Return the current date and time, optionally formatted for a specific IANA timezone (e.g. 'Asia/Karachi', 'America/New_York', 'UTC'). Defaults to UTC when omitted.",
      inputSchema: z.object({
        timezone: z
          .string()
          .trim()
          .min(1)
          .max(64)
          .optional()
          .describe(
            "Optional IANA timezone identifier such as 'Asia/Karachi' or 'Europe/London'. Defaults to 'UTC'.",
          ),
      }),
      outputSchema: z.object({
        timezone: z.string(),
        isoUtc: z.string(),
        formatted: z.string(),
      }),
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: false,
      },
    },
    async ({ timezone }) => {
      const tz = timezone ?? "UTC";
      const now = new Date();

      try {
        const formatted = new Intl.DateTimeFormat("en-US", {
          timeZone: tz,
          dateStyle: "full",
          timeStyle: "long",
        }).format(now);

        const output = {
          timezone: tz,
          isoUtc: now.toISOString(),
          formatted,
        };

        return {
          content: [
            {
              type: "text",
              text: `Current time in ${tz}: ${formatted}`,
            },
          ],
          structuredContent: output,
        };
      } catch {
        return {
          isError: true,
          content: [
            {
              type: "text",
              text: `Invalid IANA timezone "${tz}". Provide a valid identifier such as "UTC", "Asia/Karachi", or "America/New_York".`,
            },
          ],
        };
      }
    },
  );

  return server;
}

// Created once at module level; calls createServer() for every /mcp request.
const mcpHandler = createMcpHandler(createServer, {
  route: "/mcp",
});

export default {
  async fetch(
    request: Request,
    env: Env,
    ctx: ExecutionContext,
  ): Promise<Response> {
    const url = new URL(request.url);

    if (url.pathname === "/mcp") {
      return mcpHandler(request, env, ctx);
    }

    if (url.pathname === "/health") {
      return Response.json({ status: "ok", service: "learn-mcp-step-01" });
    }

    return new Response("Not found. MCP endpoint is at /mcp.", { status: 404 });
  },
};
