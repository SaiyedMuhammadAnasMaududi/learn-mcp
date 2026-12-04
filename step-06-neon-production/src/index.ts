import { includeStructuredContentAsText } from "./structured-text.js";
import { consentPage, signInPage } from "./oauth-pages.js";
import {
  oauthProviderAuthServerMetadata,
  oauthProviderOpenIdConfigMetadata,
} from "@better-auth/oauth-provider";
import { McpServer } from "@modelcontextprotocol/server";
import { createMcpHandler } from "agents/mcp/server";
import { z } from "zod";
import { createAuth } from "./auth.js";
import { createHyperdriveExecutor, type TenantDbExecutor } from "./db.js";
import { createOrder, getSalesSummary, listOrders } from "./sales.js";
import {
  resolveCallerContext,
  UnauthorizedError,
  type CallerContext,
} from "./tenant.js";

export function createProductionSalesServer(
  caller: CallerContext,
  db: TenantDbExecutor,
): McpServer {
  const server = new McpServer({
    name: "learn-mcp-step-06",
    version: "0.1.0",
  });
  // Claude reads only text content: also send structuredContent as JSON text.
  includeStructuredContentAsText(server);

  server.registerTool(
    "list_orders",
    {
      title: "List Orders (Paginated)",
      description:
        "List sales orders for your company with optional date, customer, or product filters and cursor pagination.",
      inputSchema: z.object({
        startDate: z
          .string()
          .regex(/^\d{4}-\d{2}-\d{2}$/)
          .optional(),
        endDate: z
          .string()
          .regex(/^\d{4}-\d{2}-\d{2}$/)
          .optional(),
        customerId: z.string().trim().min(1).max(64).optional(),
        productId: z.string().trim().min(1).max(64).optional(),
        cursor: z.string().trim().min(1).max(64).optional(),
        limit: z.number().int().min(1).max(25).default(10),
      }),
      outputSchema: z.object({
        orders: z.array(z.record(z.string(), z.unknown())),
        nextCursor: z.string().nullable(),
      }),
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async (args) => {
      const result = await listOrders(db, caller.orgId, args);
      return {
        content: [
          {
            type: "text",
            text: `Returned ${result.orders.length} order(s).${result.nextCursor ? ` Next cursor: ${result.nextCursor}` : ""}`,
          },
        ],
        structuredContent: result,
      };
    },
  );

  server.registerTool(
    "get_sales_summary",
    {
      title: "Get Sales Summary",
      description:
        "Summarize non-cancelled sales revenue grouped by month, product, or customer.",
      inputSchema: z.object({
        groupBy: z.enum(["month", "product", "customer"]),
      }),
      outputSchema: z.object({
        groupBy: z.string(),
        rows: z.array(z.record(z.string(), z.unknown())),
      }),
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async ({ groupBy }) => {
      const rows = await getSalesSummary(db, caller.orgId, groupBy);
      return {
        content: [
          {
            type: "text",
            text: `Sales summary grouped by ${groupBy}: ${rows.length} bucket(s).`,
          },
        ],
        structuredContent: { groupBy, rows },
      };
    },
  );

  server.registerTool(
    "create_order",
    {
      title: "Create Sales Order",
      description:
        "Create a new pending order and its line items in a single Postgres transaction, locking in current catalog prices.",
      inputSchema: z.object({
        customerId: z.string().trim().min(1).max(64),
        orderDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
        items: z
          .array(
            z.object({
              productId: z.string().trim().min(1).max(64),
              quantity: z.number().int().min(1).max(10000),
            }),
          )
          .min(1)
          .max(50),
      }),
      outputSchema: z.object({
        orderId: z.string(),
        totalCents: z.number(),
      }),
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: false,
      },
    },
    async (args) => {
      try {
        const result = await createOrder(db, caller.orgId, args);
        if (!result.ok) {
          return {
            isError: true,
            content: [{ type: "text", text: result.error }],
          };
        }
        return {
          content: [
            {
              type: "text",
              text: `Created order ${result.orderId} (total ${result.totalCents} cents).`,
            },
          ],
          structuredContent: {
            orderId: result.orderId,
            totalCents: result.totalCents,
          },
        };
      } catch (err) {
        const message =
          err instanceof Error && err.message.startsWith("Resource not found:")
            ? err.message
            : "Could not create order due to invalid input.";
        return {
          isError: true,
          content: [{ type: "text", text: message }],
        };
      }
    },
  );

  return server;
}

function unauthorizedResponse(origin: string, message: string): Response {
  return new Response(JSON.stringify({ error: "unauthorized", message }), {
    status: 401,
    headers: {
      "Content-Type": "application/json",
      "WWW-Authenticate": `Bearer resource_metadata="${origin}/.well-known/oauth-protected-resource"${message.startsWith("Missing") ? "" : ', error="invalid_token"'}`,
    },
  });
}

export default {
  async fetch(
    request: Request,
    env: Env,
    ctx: ExecutionContext,
  ): Promise<Response> {
    const url = new URL(request.url);
    const origin = url.origin;
    const auth = createAuth(env, origin);

    if (url.pathname === "/.well-known/oauth-protected-resource" || url.pathname === "/.well-known/oauth-protected-resource/mcp") {
      return Response.json({
        resource: `${origin}/mcp`,
        authorization_servers: [`${origin}/api/auth`],
        scopes_supported: ["openid", "profile", "email", "offline_access"],
        bearer_methods_supported: ["header"],
      });
    }

    // RFC 8414: metadata for issuer <origin>/api/auth lives at this path-suffixed URL; the bare path is kept for older clients.
    if (url.pathname === "/.well-known/oauth-authorization-server" || url.pathname === "/.well-known/oauth-authorization-server/api/auth") {
      return oauthProviderAuthServerMetadata(auth)(request);
    }

    if (url.pathname === "/.well-known/openid-configuration" || url.pathname === "/.well-known/openid-configuration/api/auth") {
      return oauthProviderOpenIdConfigMetadata(auth)(request);
    }

    // Pages Better Auth's OAuth provider sends people to when an AI client connects.
    if (url.pathname === "/sign-in") return signInPage();
    if (url.pathname === "/consent") return consentPage();
    if (url.pathname.startsWith("/api/auth")) {
      return auth.handler(request);
    }

    if (url.pathname === "/mcp") {
      let caller: CallerContext;
      try {
        caller = await resolveCallerContext(request, env);
      } catch (err) {
        const message =
          err instanceof UnauthorizedError ? err.message : "Unauthorized";
        return unauthorizedResponse(origin, message);
      }

      const connectionString =
        env.HYPERDRIVE?.connectionString ?? env.DATABASE_URL;
      if (!connectionString) {
        return new Response("Missing HYPERDRIVE or DATABASE_URL binding.", {
          status: 500,
        });
      }

      const db = createHyperdriveExecutor(connectionString);
      const handler = createMcpHandler(
        () => createProductionSalesServer(caller, db),
        { route: "/mcp" },
      );
      return handler(request, env, ctx);
    }

    if (url.pathname === "/health") {
      return Response.json({ status: "ok", service: "learn-mcp-step-06" });
    }

    return new Response("Not found. MCP endpoint is at /mcp.", { status: 404 });
  },
};
