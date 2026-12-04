import { EXTENSION_ID } from "@modelcontextprotocol/ext-apps/server";
import { includeStructuredContentAsText } from "./structured-text.js";
import { consentPage, signInPage } from "./oauth-pages.js";
import {
  oauthProviderAuthServerMetadata,
  oauthProviderOpenIdConfigMetadata,
} from "@better-auth/oauth-provider";
import {
  registerAppResource,
  registerAppTool,
  RESOURCE_MIME_TYPE,
} from "@modelcontextprotocol/ext-apps/server";
import { McpServer } from "@modelcontextprotocol/server";
import { createMcpHandler } from "agents/mcp/server";
import { z } from "zod";
import { createAuth } from "./auth.js";
import {
  CompanyUsage,
  handleStripeWebhook,
  meterRequest,
  registerBillingTools,
} from "./billing.js";
import { registerCompanyTools } from "./company-tools.js";
import { registerDashboardTools } from "./dashboard.js";
import { resolveTenantDb, type TenantDbExecutor } from "./db.js";
import { registerDraftTools } from "./draft-tools.js";
import { createWorkersAiEmbedder, type Embedder } from "./embeddings.js";
import {
  deliverEventMessage,
  emitDomainEvent,
  registerEventTools,
  type EventQueueMessage,
} from "./events.js";
import { WIDGET_HTML } from "./generated/widgets.js";
import {
  handleImportQueue,
  registerImportTools,
  type ImportQueueMessage,
} from "./imports.js";
import {
  registerWorkflowTools,
  SalesReportWorkflow,
} from "./report-workflow.js";
import { auditLog, validateTokenAudience } from "./security.js";
import { withSpan } from "./telemetry.js";
import { registerTaskTools } from "./tasks.js";
import {
  addPolicyDocument,
  findProducts,
  searchSalesPolicy,
} from "./retrieval.js";
import { createOrder, getSalesSummary, listOrders } from "./sales.js";
import {
  createTenantSkillsExtension,
  getCompanyPlaybook,
  saveCompanyPlaybook,
} from "./skills.js";
import {
  resolveTenantContext,
  UnauthorizedError,
  type TenantContext,
} from "./tenant.js";
import { UserState } from "./user-state.js";

export { CompanyUsage, SalesReportWorkflow, UserState };

export const ORDERS_TABLE_URI = "ui://stockroom/orders-table.html";
export const SALES_CHART_URI = "ui://stockroom/sales-chart.html";
export const ORDER_FORM_URI = "ui://stockroom/order-form.html";

export function createAppsServer(
  env: Env,
  tenant: TenantContext,
  db: TenantDbExecutor,
  embedder: Embedder,
  skillsExt?: Awaited<ReturnType<typeof createTenantSkillsExtension>>,
  origin = "https://stockroom.example.com",
): McpServer {
  const server = new McpServer({
    name: "learn-mcp-step-20",
    version: "0.1.0",
  },
  // Declare MCP Apps support, so hosts like Claude know to render our ui:// widgets.
  { capabilities: { extensions: { [EXTENSION_ID]: {} } } });
  // Claude reads only text content: also send structuredContent as JSON text.
  includeStructuredContentAsText(server);

  if (skillsExt) {
    skillsExt.attach(server);
  }

  registerCompanyTools(server, env, tenant);
  registerDraftTools(server, env, tenant, db);
  registerImportTools(server, env, tenant, db);
  registerWorkflowTools(server, env, tenant);
  registerTaskTools(server, env, tenant);
  registerEventTools(server, env, tenant);
  registerDashboardTools(server, env, tenant, db);
  registerBillingTools(server, env, tenant, origin);

  server.registerTool(
    "update_company_playbook",
    {
      title: "Update Company Playbook (Admin Only)",
      description:
        "Update your company's sales targets, payment terms, and sign-off rule served in the company-playbook skill. Requires 'admin' or 'owner'.",
      inputSchema: z.object({
        monthlyTargetPkr: z.number().int().min(1000).max(1_000_000_000).optional(),
        paymentTerms: z.string().trim().min(3).max(300).optional(),
        signOffRule: z.string().trim().min(3).max(300).optional(),
      }),
      outputSchema: z.object({
        orgId: z.string(),
        monthlyTargetPkr: z.number(),
        paymentTerms: z.string(),
        signOffRule: z.string(),
      }),
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async (updates) => {
      if (tenant.role !== "admin" && tenant.role !== "owner") {
        return {
          isError: true,
          content: [
            {
              type: "text",
              text: "403 Forbidden: only company admins or owners can update the company playbook.",
            },
          ],
        };
      }
      const existing = await getCompanyPlaybook(env.SETTINGS, tenant.orgId);
      const merged = {
        monthlyTargetPkr: updates.monthlyTargetPkr ?? existing.monthlyTargetPkr,
        paymentTerms: updates.paymentTerms ?? existing.paymentTerms,
        signOffRule: updates.signOffRule ?? existing.signOffRule,
      };
      await saveCompanyPlaybook(env.SETTINGS, tenant.orgId, merged);
      return {
        content: [
          {
            type: "text",
            text: `Updated company playbook for ${tenant.orgId}.`,
          },
        ],
        structuredContent: { orgId: tenant.orgId, ...merged },
      };
    },
  );

  // Register MCP App UI resources (ui://)
  registerAppResource(
    server,
    "Orders Table Widget",
    ORDERS_TABLE_URI,
    { description: "Interactive Stockroom orders table." },
    async () => ({
      contents: [
        {
          uri: ORDERS_TABLE_URI,
          mimeType: RESOURCE_MIME_TYPE,
          text: WIDGET_HTML.ordersTable,
        },
      ],
    }),
  );

  registerAppResource(
    server,
    "Sales Chart Widget",
    SALES_CHART_URI,
    { description: "Interactive Stockroom sales revenue bar chart." },
    async () => ({
      contents: [
        {
          uri: SALES_CHART_URI,
          mimeType: RESOURCE_MIME_TYPE,
          text: WIDGET_HTML.salesChart,
        },
      ],
    }),
  );

  registerAppResource(
    server,
    "Order Form Widget",
    ORDER_FORM_URI,
    { description: "Interactive Stockroom new order entry form." },
    async () => ({
      contents: [
        {
          uri: ORDER_FORM_URI,
          mimeType: RESOURCE_MIME_TYPE,
          text: WIDGET_HTML.orderForm,
        },
      ],
    }),
  );

  // Tools linked to MCP App widgets
  registerAppTool(
    server,
    "list_orders",
    {
      title: "List Orders (Table View)",
      description:
        "List sales orders for your active company and render an interactive orders table.",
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
      _meta: { ui: { resourceUri: ORDERS_TABLE_URI } },
    },
    async (args) => {
      const result = await listOrders(db, tenant.orgId, args);
      return {
        content: [
          {
            type: "text",
            text: `Returned ${result.orders.length} order(s).`,
          },
        ],
        structuredContent: result,
      };
    },
  );

  registerAppTool(
    server,
    "get_sales_summary",
    {
      title: "Get Sales Summary (Chart View)",
      description:
        "Summarize sales revenue by month, product, or customer and render a sales chart.",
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
      _meta: { ui: { resourceUri: SALES_CHART_URI } },
    },
    async ({ groupBy }) => {
      const rows = await getSalesSummary(db, tenant.orgId, groupBy);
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

  registerAppTool(
    server,
    "open_order_form",
    {
      title: "Open Order Entry Form",
      description:
        "Show the interactive order-entry form so the user can fill and submit a new sales order.",
      inputSchema: z.object({}),
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
      _meta: { ui: { resourceUri: ORDER_FORM_URI } },
    },
    async () => ({
      content: [
        {
          type: "text",
          text: "Opened the Stockroom order entry form.",
        },
      ],
    }),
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
      await emitDomainEvent(env, tenant, "order.created", {
        orderId: result.orderId,
        totalCents: result.totalCents,
      });
      return {
        content: [{ type: "text", text: `Created order ${result.orderId}.` }],
        structuredContent: {
          orderId: result.orderId,
          totalCents: result.totalCents,
        },
      };
    },
  );

  server.registerTool(
    "search_sales_policy",
    {
      title: "Search Sales Policy",
      description: "Search your company's sales policy documents by meaning.",
      inputSchema: z.object({ query: z.string().trim().min(3).max(500) }),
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
      title: "Find Products",
      description: "Find products by meaning from their descriptions.",
      inputSchema: z.object({ query: z.string().trim().min(2).max(300) }),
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
        content: [{ type: "text", text: `Found ${products.length} product(s).` }],
        structuredContent: { products },
      };
    },
  );

  server.registerTool(
    "add_policy_document",
    {
      title: "Add Policy Document (Admin Only)",
      description: "Index a company policy document.",
      inputSchema: z.object({
        title: z.string().trim().min(2).max(120),
        content: z.string().trim().min(5).max(20000),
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
          content: [{ type: "text", text: "403 Forbidden: admin role required." }],
        };
      }
      const res = await addPolicyDocument(db, embedder, tenant.orgId, title, content);
      return {
        content: [{ type: "text", text: `Indexed "${title}" (${res.passageCount} passages).` }],
        structuredContent: res,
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

    if (url.pathname === "/webhooks/stripe" && request.method === "POST") {
      return handleStripeWebhook(request, env);
    }

    // Where Stripe Checkout sends the user back. The plan itself changes only
    // when the signed webhook arrives, never because someone opened this page.
    if (url.pathname === "/billing/success" || url.pathname === "/billing/cancelled") {
      const done = url.pathname === "/billing/success";
      return new Response(
        `<!doctype html><meta charset="utf-8"><title>Stockroom billing</title><body style="font-family:system-ui;max-width:32rem;margin:4rem auto"><h1>${done ? "Payment received" : "Checkout cancelled"}</h1><p>${done ? "Your plan updates as soon as Stripe confirms the payment. Go back to the chat and ask for your plan." : "Nothing was charged. You can close this tab and go back to the chat."}</p></body>`,
        { headers: { "Content-Type": "text/html; charset=utf-8" } },
      );
    }

    if (url.pathname === "/mcp") {
      let tenant: TenantContext;
      try {
        tenant = await resolveTenantContext(request, env);
        const tokenAud = request.headers.get("X-Token-Audience");
        if (!validateTokenAudience(tokenAud, `${origin}/mcp`)) {
          throw new UnauthorizedError("Token audience mismatch.");
        }
      } catch (err) {
        const message =
          err instanceof UnauthorizedError ? err.message : "Unauthorized";
        return unauthorizedResponse(origin, message);
      }

      // Metering: counts tool calls against the company's plan, but never
      // blocks the billing tools, so an over-limit company can still upgrade.
      const overLimit = await meterRequest(request, env, tenant.orgId);
      if (overLimit) return overLimit;

      auditLog({
        orgId: tenant.orgId,
        userId: tenant.userId,
        tool: "mcp_request",
        outcome: "ok",
      });

      return withSpan(
        "mcp.request",
        { orgId: tenant.orgId, userId: tenant.userId, tier: tenant.tier },
        async () => {
          const db = resolveTenantDb(env, tenant);
          const embedder = createWorkersAiEmbedder(env.AI);
          const skillsExt = await createTenantSkillsExtension(
            env.SETTINGS,
            tenant.orgId,
          );
          const handler = createMcpHandler(
            () => createAppsServer(env, tenant, db, embedder, skillsExt, origin),
            { route: "/mcp" },
          );
          return handler(request, env, ctx);
        },
      );
    }

    if (url.pathname === "/health") {
      return Response.json({ status: "ok", service: "learn-mcp-step-20" });
    }

    return new Response("Not found. MCP endpoint is at /mcp.", { status: 404 });
  },
  async queue(
    batch: MessageBatch<ImportQueueMessage | EventQueueMessage>,
    env: Env,
  ): Promise<void> {
    if (batch.queue === "sales-events") {
      for (const message of batch.messages) {
        await deliverEventMessage(env, message.body as EventQueueMessage);
        message.ack();
      }
      return;
    }
    await handleImportQueue(batch as MessageBatch<ImportQueueMessage>, env);
  },
};
