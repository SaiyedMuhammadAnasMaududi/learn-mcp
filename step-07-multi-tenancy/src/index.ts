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
import { resolveTenantDb, type TenantDbExecutor } from "./db.js";
import { createOrder, getSalesSummary, listOrders } from "./sales.js";
import {
  resolveTenantContext,
  tenantKey,
  UnauthorizedError,
  type TenantContext,
} from "./tenant.js";

export interface CompanySettings {
  currency: string;
  defaultPageSize: number;
  allowOrderCreation: boolean;
}

const DEFAULT_SETTINGS: CompanySettings = {
  currency: "PKR",
  defaultPageSize: 10,
  allowOrderCreation: true,
};

export function createMultiTenantServer(
  env: Env,
  tenant: TenantContext,
  db: TenantDbExecutor,
): McpServer {
  const server = new McpServer({
    name: "learn-mcp-step-07",
    version: "0.1.0",
  });
  // Claude reads only text content: also send structuredContent as JSON text.
  includeStructuredContentAsText(server);

  server.registerTool(
    "list_my_companies",
    {
      title: "List My Companies",
      description:
        "List all companies the signed-in user belongs to, along with their role and active company.",
      inputSchema: z.object({}),
      outputSchema: z.object({
        activeOrgId: z.string(),
        companies: z.array(
          z.object({
            id: z.string(),
            name: z.string(),
            role: z.string(),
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
    async () => {
      const rows = await env.AUTH_DB.prepare(
        `SELECT o.id, o.name, m.role
         FROM member m
         JOIN organization o ON o.id = m.organizationId
         WHERE m.userId = ?1
         ORDER BY o.name ASC`,
      )
        .bind(tenant.userId)
        .all<{ id: string; name: string; role: string }>();

      const companies = rows.results ?? [];
      return {
        content: [
          {
            type: "text",
            text: `You belong to ${companies.length} company(ies). Active company: ${tenant.orgId} (${tenant.tier} tier).`,
          },
        ],
        structuredContent: {
          activeOrgId: tenant.orgId,
          companies,
        },
      };
    },
  );

  server.registerTool(
    "get_company_settings",
    {
      title: "Get Company Settings",
      description:
        "Fetch settings for your active company from Workers KV (tenant-scoped).",
      inputSchema: z.object({}),
      outputSchema: z.object({
        orgId: z.string(),
        tier: z.string(),
        settings: z.object({
          currency: z.string(),
          defaultPageSize: z.number(),
          allowOrderCreation: z.boolean(),
        }),
      }),
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async () => {
      const key = tenantKey(tenant.orgId, "settings");
      const stored = await env.SETTINGS.get<CompanySettings>(key, "json");
      const settings = stored ?? DEFAULT_SETTINGS;

      return {
        content: [
          {
            type: "text",
            text: `Settings for ${tenant.orgId}: currency=${settings.currency}, pageSize=${settings.defaultPageSize}.`,
          },
        ],
        structuredContent: {
          orgId: tenant.orgId,
          tier: tenant.tier,
          settings,
        },
      };
    },
  );

  server.registerTool(
    "update_company_settings",
    {
      title: "Update Company Settings (Admin Only)",
      description:
        "Update settings for your active company. Requires 'admin' or 'owner' role.",
      inputSchema: z.object({
        currency: z.enum(["PKR", "USD", "EUR", "GBP"]).optional(),
        defaultPageSize: z.number().int().min(5).max(25).optional(),
        allowOrderCreation: z.boolean().optional(),
      }),
      outputSchema: z.object({
        orgId: z.string(),
        settings: z.object({
          currency: z.string(),
          defaultPageSize: z.number(),
          allowOrderCreation: z.boolean(),
        }),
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
              text: "403 Forbidden: only company admins or owners can update company settings.",
            },
          ],
        };
      }

      const key = tenantKey(tenant.orgId, "settings");
      const existing =
        (await env.SETTINGS.get<CompanySettings>(key, "json")) ??
        DEFAULT_SETTINGS;
      const merged: CompanySettings = {
        currency: updates.currency ?? existing.currency,
        defaultPageSize: updates.defaultPageSize ?? existing.defaultPageSize,
        allowOrderCreation:
          updates.allowOrderCreation ?? existing.allowOrderCreation,
      };
      await env.SETTINGS.put(key, JSON.stringify(merged));

      return {
        content: [
          {
            type: "text",
            text: `Updated settings for ${tenant.orgId}.`,
          },
        ],
        structuredContent: { orgId: tenant.orgId, settings: merged },
      };
    },
  );

  server.registerTool(
    "invite_member",
    {
      title: "Invite Company Member (Admin Only)",
      description:
        "Invite an email address to join your active company with a role. Requires 'admin' or 'owner'.",
      inputSchema: z.object({
        email: z.string().email(),
        role: z.enum(["member", "admin"]).default("member"),
      }),
      outputSchema: z.object({
        invitationId: z.string(),
        email: z.string(),
        role: z.string(),
      }),
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: false,
      },
    },
    async ({ email, role }) => {
      if (tenant.role !== "admin" && tenant.role !== "owner") {
        return {
          isError: true,
          content: [
            {
              type: "text",
              text: "403 Forbidden: only company admins or owners can invite members.",
            },
          ],
        };
      }

      const invitationId = crypto.randomUUID();
      const expiresAt = new Date(Date.now() + 7 * 86400_000).toISOString();
      await env.AUTH_DB.prepare(
        "INSERT INTO invitation (id, organizationId, email, role, status, expiresAt, inviterId) VALUES (?1, ?2, ?3, ?4, 'pending', ?5, ?6)",
      )
        .bind(
          invitationId,
          tenant.orgId,
          email.toLowerCase(),
          role,
          expiresAt,
          tenant.userId,
        )
        .run();

      return {
        content: [
          {
            type: "text",
            text: `Invited ${email} as ${role} to company ${tenant.orgId}.`,
          },
        ],
        structuredContent: { invitationId, email, role },
      };
    },
  );

  server.registerTool(
    "remove_member",
    {
      title: "Remove Company Member (Admin Only)",
      description:
        "Remove a user from your active company. Takes effect immediately on their next request. Requires 'admin' or 'owner'.",
      inputSchema: z.object({
        userId: z.string().min(1).max(128),
      }),
      outputSchema: z.object({
        removed: z.boolean(),
        userId: z.string(),
      }),
      annotations: {
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async ({ userId }) => {
      if (tenant.role !== "admin" && tenant.role !== "owner") {
        return {
          isError: true,
          content: [
            {
              type: "text",
              text: "403 Forbidden: only company admins or owners can remove members.",
            },
          ],
        };
      }
      if (userId === tenant.userId) {
        return {
          isError: true,
          content: [
            {
              type: "text",
              text: "Cannot remove yourself from your own active company.",
            },
          ],
        };
      }

      const res = await env.AUTH_DB.prepare(
        "DELETE FROM member WHERE organizationId = ?1 AND userId = ?2",
      )
        .bind(tenant.orgId, userId)
        .run();

      if (!res.meta.changes) {
        return {
          isError: true,
          content: [
            {
              type: "text",
              text: `Resource not found: user "${userId}" is not in your company.`,
            },
          ],
        };
      }

      return {
        content: [{ type: "text", text: `Removed user ${userId}.` }],
        structuredContent: { removed: true, userId },
      };
    },
  );

  server.registerTool(
    "list_orders",
    {
      title: "List Orders (Paginated)",
      description:
        "List sales orders for your active company with optional filters and cursor pagination.",
      inputSchema: z.object({
        startDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
        endDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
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
      try {
        const result = await createOrder(db, tenant.orgId, args);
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
            : "Could not create order.";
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
      let tenant: TenantContext;
      try {
        tenant = await resolveTenantContext(request, env);
      } catch (err) {
        const message =
          err instanceof UnauthorizedError ? err.message : "Unauthorized";
        return unauthorizedResponse(origin, message);
      }

      const db = resolveTenantDb(env, tenant);
      const handler = createMcpHandler(
        () => createMultiTenantServer(env, tenant, db),
        { route: "/mcp" },
      );
      return handler(request, env, ctx);
    }

    if (url.pathname === "/health") {
      return Response.json({ status: "ok", service: "learn-mcp-step-07" });
    }

    return new Response("Not found. MCP endpoint is at /mcp.", { status: 404 });
  },
};
