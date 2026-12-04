import { EXTENSION_ID } from "@modelcontextprotocol/ext-apps/server";
import { includeStructuredContentAsText } from "./structured-text.js";
import { consentPage, signInPage } from "./oauth-pages.js";
import {
  oauthProviderAuthServerMetadata,
  oauthProviderOpenIdConfigMetadata,
} from "@better-auth/oauth-provider";
import { McpServer } from "@modelcontextprotocol/server";
import { createMcpHandler } from "agents/mcp/server";
import { createAuth } from "./auth.js";
import { resolveTenantDb, type TenantDbExecutor } from "./db.js";
import { InventoryDraftState } from "./inventory-draft.js";
import { registerInventoryTools } from "./inventory-tools.js";
import { createInventorySkillsExtension } from "./inventory-skills.js";
import { auditLog, validateTokenAudience } from "./security.js";
import { withSpan } from "./telemetry.js";
import {
  resolveTenantContext,
  UnauthorizedError,
  type TenantContext,
} from "./tenant.js";

export { InventoryDraftState };

export {
  KPI_DASHBOARD_URI,
  PO_CARD_URI,
  REORDER_FORM_URI,
  STOCK_TABLE_URI,
} from "./inventory-tools.js";

export function createInventoryServer(
  env: Env,
  tenant: TenantContext,
  db: TenantDbExecutor,
  skillsExt?: Awaited<ReturnType<typeof createInventorySkillsExtension>>,
): McpServer {
  const server = new McpServer({
    name: "learn-mcp-step-21",
    version: "0.2.0",
  },
  // Declare MCP Apps support, so hosts like Claude know to render our ui:// widgets.
  { capabilities: { extensions: { [EXTENSION_ID]: {} } } });
  // Claude reads only text content: also send structuredContent as JSON text.
  includeStructuredContentAsText(server);

  if (skillsExt) {
    skillsExt.attach(server);
  }

  registerInventoryTools(server, env, tenant, db);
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
        const tokenAud = request.headers.get("X-Token-Audience");
        if (!validateTokenAudience(tokenAud, `${origin}/mcp`)) {
          throw new UnauthorizedError("Token audience mismatch.");
        }
      } catch (err) {
        const message =
          err instanceof UnauthorizedError ? err.message : "Unauthorized";
        return unauthorizedResponse(origin, message);
      }

      auditLog({
        orgId: tenant.orgId,
        userId: tenant.userId,
        tool: "mcp_request",
        outcome: "ok",
      });

      return withSpan(
        "mcp.inventory",
        { orgId: tenant.orgId, userId: tenant.userId, tier: tenant.tier },
        async () => {
          const db = resolveTenantDb(env, tenant);
          const skillsExt = await createInventorySkillsExtension(
            env.SETTINGS,
            tenant.orgId,
          );
          const handler = createMcpHandler(
            () => createInventoryServer(env, tenant, db, skillsExt),
            { route: "/mcp" },
          );
          return handler(request, env, ctx);
        },
      );
    }

    if (url.pathname === "/health") {
      return Response.json({ status: "ok", service: "learn-mcp-step-21" });
    }

    return new Response("Not found. MCP endpoint is at /mcp.", { status: 404 });
  },
};
