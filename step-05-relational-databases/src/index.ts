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
import {
  BUSINESS_QUESTIONS,
  compareDesigns,
  createNeonQueryRunner,
  runBusinessQuestion,
  SCHEMA_DESCRIPTION,
  type BusinessQuestion,
  type QueryRunner,
} from "./sales.js";
import {
  resolveCallerContext,
  UnauthorizedError,
  type CallerContext,
} from "./tenant.js";

export function createSalesServer(
  caller: CallerContext,
  queryRunner: QueryRunner,
): McpServer {
  const server = new McpServer({
    name: "learn-mcp-step-05",
    version: "0.1.0",
  });
  // Claude reads only text content: also send structuredContent as JSON text.
  includeStructuredContentAsText(server);

  server.registerTool(
    "describe_schema",
    {
      title: "Describe Sales Schema",
      description:
        "Return the normalized 3NF Neon Postgres schema (tables, columns, primary keys, and foreign keys) used by Stockroom.",
      inputSchema: z.object({}),
      outputSchema: z.object({
        normalForm: z.string(),
        tables: z.array(z.record(z.string(), z.unknown())),
      }),
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async () => ({
      content: [
        {
          type: "text",
          text: `Schema (${SCHEMA_DESCRIPTION.normalForm}) has ${SCHEMA_DESCRIPTION.tables.length} tables: ${SCHEMA_DESCRIPTION.tables.map((t) => t.name).join(", ")}.`,
        },
      ],
      structuredContent: SCHEMA_DESCRIPTION,
    }),
  );

  server.registerTool(
    "answer_business_question",
    {
      title: "Answer Sales Question",
      description:
        "Run one of ten fixed, parameterized read-only sales queries scoped to the signed-in user's company. Never accepts raw SQL.",
      inputSchema: z.object({
        question: z
          .enum(BUSINESS_QUESTIONS)
          .describe("One of the ten supported Stockroom business questions."),
      }),
      outputSchema: z.object({
        question: z.string(),
        description: z.string(),
        rowCount: z.number(),
        rows: z.array(z.record(z.string(), z.unknown())),
      }),
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async ({ question }) => {
      const result = await runBusinessQuestion(
        queryRunner,
        caller.orgId,
        question as BusinessQuestion,
      );
      return {
        content: [
          {
            type: "text",
            text: `${result.description} Returned ${result.rows.length} row(s).`,
          },
        ],
        structuredContent: {
          question,
          description: result.description,
          rowCount: result.rows.length,
          rows: result.rows,
        },
      };
    },
  );

  server.registerTool(
    "compare_designs",
    {
      title: "Compare Flat vs. 3NF Design",
      description:
        "Compare staging.flat_sales against the normalized 3NF tables to show update, 1NF, or historical-price anomalies.",
      inputSchema: z.object({
        aspect: z
          .enum(["customer_cities", "multi_product_rows", "historical_price"])
          .describe("Which normalization anomaly or exception to inspect."),
      }),
      outputSchema: z.object({
        aspect: z.string(),
        flatRows: z.array(z.record(z.string(), z.unknown())),
        normalizedRows: z.array(z.record(z.string(), z.unknown())),
        anomalyExplanation: z.string(),
      }),
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async ({ aspect }) => {
      const comparison = await compareDesigns(queryRunner, caller.orgId, aspect);
      return {
        content: [{ type: "text", text: comparison.anomalyExplanation }],
        structuredContent: comparison,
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
      let caller: CallerContext;
      try {
        caller = await resolveCallerContext(request, env);
      } catch (err) {
        const message =
          err instanceof UnauthorizedError ? err.message : "Unauthorized";
        return unauthorizedResponse(origin, message);
      }

      if (!env.DATABASE_URL) {
        return new Response("Missing DATABASE_URL secret.", { status: 500 });
      }

      const queryRunner = createNeonQueryRunner(env.DATABASE_URL);
      const handler = createMcpHandler(
        () => createSalesServer(caller, queryRunner),
        { route: "/mcp" },
      );
      return handler(request, env, ctx);
    }

    if (url.pathname === "/health") {
      return Response.json({ status: "ok", service: "learn-mcp-step-05" });
    }

    return new Response("Not found. MCP endpoint is at /mcp.", { status: 404 });
  },
};
