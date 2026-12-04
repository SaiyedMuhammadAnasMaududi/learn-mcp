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
import { registerCompanyTools } from "./company-tools.js";
import { resolveTenantDb, type TenantDbExecutor } from "./db.js";
import { createWorkersAiEmbedder, type Embedder } from "./embeddings.js";
import {
  addPolicyDocument,
  findProducts,
  searchSalesPolicy,
} from "./retrieval.js";
import { createOrder, getSalesSummary, listOrders } from "./sales.js";
import {
  resolveTenantContext,
  UnauthorizedError,
  type TenantContext,
} from "./tenant.js";

export function createSemanticServer(
  env: Env,
  tenant: TenantContext,
  db: TenantDbExecutor,
  embedder: Embedder,
): McpServer {
  const server = new McpServer({
    name: "learn-mcp-step-08",
    version: "0.1.0",
  });
  // Claude reads only text content: also send structuredContent as JSON text.
  includeStructuredContentAsText(server);

  registerCompanyTools(server, env, tenant);

  server.registerTool(
    "search_sales_policy",
    {
      title: "Search Sales Policy",
      description:
        "Search your company's sales policy documents by meaning. Returns up to 3 cited passages (document title and line number) or abstains when nothing meets the threshold.",
      inputSchema: z.object({
        query: z.string().trim().min(3).max(500),
      }),
      outputSchema: z.object({
        abstained: z.boolean(),
        message: z.string(),
        passages: z.array(
          z.object({
            documentTitle: z.string(),
            lineNumber: z.number(),
            text: z.string(),
            similarity: z.number(),
          }),
        ),
      }),
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async ({ query }) => {
      const result = await searchSalesPolicy(db, embedder, tenant.orgId, query);
      return {
        content: [{ type: "text", text: result.message }],
        structuredContent: result,
      };
    },
  );

  server.registerTool(
    "find_products",
    {
      title: "Find Products by Meaning",
      description:
        "Semantic search over your company's product descriptions using pgvector.",
      inputSchema: z.object({
        query: z.string().trim().min(2).max(300),
      }),
      outputSchema: z.object({
        products: z.array(
          z.object({
            id: z.string(),
            sku: z.string(),
            name: z.string(),
            description: z.string(),
            similarity: z.number(),
          }),
        ),
      }),
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async ({ query }) => {
      const products = await findProducts(db, embedder, tenant.orgId, query);
      return {
        content: [
          { type: "text", text: `Found ${products.length} matching product(s).` },
        ],
        structuredContent: { products },
      };
    },
  );

  server.registerTool(
    "add_policy_document",
    {
      title: "Add Policy Document (Admin Only)",
      description:
        "Split a sales policy document into one passage per rule, embed with bge-m3, and store it for your company. Requires 'admin' or 'owner'.",
      inputSchema: z.object({
        title: z.string().trim().min(2).max(120),
        content: z.string().trim().min(5).max(20000),
      }),
      outputSchema: z.object({
        documentId: z.string(),
        passageCount: z.number(),
      }),
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async ({ title, content }) => {
      if (tenant.role !== "admin" && tenant.role !== "owner") {
        return {
          isError: true,
          content: [
            {
              type: "text",
              text: "403 Forbidden: only company admins or owners can add policy documents.",
            },
          ],
        };
      }
      const res = await addPolicyDocument(
        db,
        embedder,
        tenant.orgId,
        title,
        content,
      );
      return {
        content: [
          {
            type: "text",
            text: `Indexed "${title}" (${res.passageCount} passages).`,
          },
        ],
        structuredContent: res,
      };
    },
  );

  server.registerTool(
    "list_orders",
    {
      title: "List Orders",
      description: "List sales orders for your active company.",
      inputSchema: z.object({
        customerId: z.string().trim().min(1).max(64).optional(),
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
      const result = await listOrders(db, tenant.orgId, args);
      return {
        content: [{ type: "text", text: `Returned ${result.orders.length} order(s).` }],
        structuredContent: result,
      };
    },
  );

  server.registerTool(
    "get_sales_summary",
    {
      title: "Get Sales Summary",
      description: "Summarize sales revenue by month, product, or customer.",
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
      const rows = await getSalesSummary(db, tenant.orgId, groupBy);
      return {
        content: [{ type: "text", text: `Summary (${groupBy}): ${rows.length} rows.` }],
        structuredContent: { groupBy, rows },
      };
    },
  );

  server.registerTool(
    "create_order",
    {
      title: "Create Sales Order",
      description: "Create a new sales order in your active company.",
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
      const result = await createOrder(db, tenant.orgId, args);
      if (!result.ok) {
        return { isError: true, content: [{ type: "text", text: result.error }] };
      }
      return {
        content: [{ type: "text", text: `Created order ${result.orderId}.` }],
        structuredContent: { orderId: result.orderId, totalCents: result.totalCents },
      };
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
      let tenant: TenantContext;
      try {
        tenant = await resolveTenantContext(request, env);
      } catch (err) {
        const message =
          err instanceof UnauthorizedError ? err.message : "Unauthorized";
        return unauthorizedResponse(origin, message);
      }

      const db = resolveTenantDb(env, tenant);
      const embedder = createWorkersAiEmbedder(env.AI);
      const handler = createMcpHandler(
        () => createSemanticServer(env, tenant, db, embedder),
        { route: "/mcp" },
      );
      return handler(request, env, ctx);
    }

    if (url.pathname === "/health") {
      return Response.json({ status: "ok", service: "learn-mcp-step-08" });
    }

    return new Response("Not found. MCP endpoint is at /mcp.", { status: 404 });
  },
};
