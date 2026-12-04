import { includeStructuredContentAsText } from "./structured-text.js";
import {
  oauthProviderAuthServerMetadata,
  oauthProviderOpenIdConfigMetadata,
} from "@better-auth/oauth-provider";
import {
  McpServer,
  ResourceNotFoundError,
  ResourceTemplate,
} from "@modelcontextprotocol/server";
import { createMcpHandler } from "agents/mcp/server";
import { z } from "zod";
import { createAuth } from "./auth.js";
import { consentPage, signInPage } from "./oauth-pages.js";
import {
  createNote,
  deleteNote,
  getNote,
  listNotes,
  type NoteCategory,
} from "./notes.js";
import {
  resolveCallerContext,
  UnauthorizedError,
  type CallerContext,
} from "./tenant.js";

const NoteCategorySchema = z.enum(["call", "follow_up", "pricing", "general"]);

const NoteSchema = z.object({
  id: z.string(),
  orgId: z.string(),
  userId: z.string(),
  accountName: z.string(),
  category: NoteCategorySchema,
  body: z.string(),
  tags: z.array(z.string()),
  createdAt: z.string(),
});

function createServer(
  env: Env,
  caller: CallerContext,
  onResourcesChanged: () => void,
): McpServer {
  const server = new McpServer({
    name: "learn-mcp-step-04",
    version: "0.1.0",
  });
  // Claude reads only text content: also send structuredContent as JSON text.
  includeStructuredContentAsText(server);

  const scope = { orgId: caller.orgId, userId: caller.userId };

  server.registerTool(
    "list_notes",
    {
      title: "List My Account Notes",
      description:
        "List your own Stockroom sales account notes in your current company, newest first.",
      inputSchema: z.object({
        category: NoteCategorySchema.optional(),
        tag: z.string().trim().min(1).max(32).optional(),
        limit: z.number().int().min(1).max(50).optional(),
      }),
      outputSchema: z.object({
        count: z.number(),
        notes: z.array(NoteSchema),
      }),
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async ({ category, tag, limit }) => {
      const notes = await listNotes(env.NOTES, scope, {
        category: category as NoteCategory | undefined,
        tag,
        limit: limit ?? 20,
      });

      const summary =
        notes.length === 0
          ? "No matching account notes found."
          : `Found ${notes.length} note(s) for your account.`;

      return {
        content: [{ type: "text", text: summary }],
        structuredContent: { count: notes.length, notes },
      };
    },
  );

  server.registerTool(
    "get_note",
    {
      title: "Get My Account Note",
      description: "Fetch one of your own account notes by UUID.",
      inputSchema: z.object({
        id: z.string().uuid(),
      }),
      outputSchema: z.object({
        note: NoteSchema,
      }),
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async ({ id }) => {
      const note = await getNote(env.NOTES, scope, id);
      if (!note) {
        return {
          isError: true,
          content: [
            {
              type: "text",
              text: `No note found with ID "${id}" for your account. Call list_notes to see your notes.`,
            },
          ],
        };
      }

      return {
        content: [
          {
            type: "text",
            text: `Note ${note.id} for ${note.accountName}: ${note.body}`,
          },
        ],
        structuredContent: { note },
      };
    },
  );

  server.registerTool(
    "create_note",
    {
      title: "Create Account Note",
      description:
        "Create a new sales account note scoped to your user and company.",
      inputSchema: z.object({
        accountName: z.string().trim().min(1).max(120),
        category: NoteCategorySchema.default("general"),
        body: z.string().trim().min(1).max(2000),
        tags: z.array(z.string().trim().min(1).max(32)).max(10).default([]),
      }),
      outputSchema: z.object({
        note: NoteSchema,
      }),
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: false,
      },
    },
    async ({ accountName, category, body, tags }) => {
      const note = await createNote(env.NOTES, scope, {
        accountName,
        category,
        body,
        tags,
      });
      onResourcesChanged();

      return {
        content: [
          {
            type: "text",
            text: `Saved note ${note.id} for ${note.accountName}.`,
          },
        ],
        structuredContent: { note },
      };
    },
  );

  server.registerTool(
    "delete_note",
    {
      title: "Delete My Account Note",
      description: "Delete one of your own account notes by UUID.",
      inputSchema: z.object({
        id: z.string().uuid(),
      }),
      outputSchema: z.object({
        deleted: z.boolean(),
        id: z.string(),
      }),
      annotations: {
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async ({ id }) => {
      const deleted = await deleteNote(env.NOTES, scope, id);
      if (!deleted) {
        return {
          isError: true,
          content: [
            {
              type: "text",
              text: `Cannot delete: no note exists with ID "${id}" for your account.`,
            },
          ],
        };
      }
      onResourcesChanged();

      return {
        content: [{ type: "text", text: `Deleted note ${id}.` }],
        structuredContent: { deleted: true, id },
      };
    },
  );

  server.registerTool(
    "list_company_members",
    {
      title: "List Company Members (Admin Only)",
      description:
        "List all members and their roles in your current company. Requires 'admin' or 'owner' role.",
      inputSchema: z.object({}),
      outputSchema: z.object({
        orgId: z.string(),
        members: z.array(
          z.object({
            userId: z.string(),
            name: z.string(),
            email: z.string(),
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
      if (caller.role !== "admin" && caller.role !== "owner") {
        return {
          isError: true,
          content: [
            {
              type: "text",
              text: "403 Forbidden: only company admins or owners can list company members.",
            },
          ],
        };
      }

      const rows = await env.AUTH_DB.prepare(
        `SELECT m.userId, u.name, u.email, m.role
         FROM member m
         JOIN user u ON u.id = m.userId
         WHERE m.organizationId = ?1
         ORDER BY m.createdAt ASC`,
      )
        .bind(caller.orgId)
        .all<{ userId: string; name: string; email: string; role: string }>();

      const members = rows.results ?? [];
      return {
        content: [
          {
            type: "text",
            text: `Company ${caller.orgId} has ${members.length} member(s).`,
          },
        ],
        structuredContent: { orgId: caller.orgId, members },
      };
    },
  );

  server.registerResource(
    "account-note",
    new ResourceTemplate("note://{id}", {
      list: async () => {
        const notes = await listNotes(env.NOTES, scope, { limit: 100 });
        return {
          resources: notes.map((note) => ({
            uri: `note://${note.id}`,
            name: `${note.accountName} (${note.category})`,
            description: note.body.slice(0, 120),
            mimeType: "text/plain",
          })),
        };
      },
    }),
    {
      title: "Account Note",
      description: "Read-only Stockroom sales account note owned by the caller.",
      mimeType: "text/plain",
      cacheHint: { ttlMs: 0, cacheScope: "private" },
    },
    async (uri, variables) => {
      const rawId = variables.id;
      const id = Array.isArray(rawId) ? rawId[0] : rawId;
      if (!id) {
        throw new ResourceNotFoundError(`Invalid note URI: ${uri.href}`);
      }
      const note = await getNote(env.NOTES, scope, id);
      if (!note) {
        throw new ResourceNotFoundError(`Note not found: ${uri.href}`);
      }
      return {
        contents: [
          {
            uri: uri.href,
            mimeType: "text/plain",
            text: `Account: ${note.accountName}\nCategory: ${note.category}\n\n${note.body}`,
          },
        ],
      };
    },
  );

  server.registerPrompt(
    "summarize_notes",
    {
      title: "Summarize Account Notes",
      description: "Summarize your Stockroom account notes.",
      argsSchema: z.object({
        tag: z.string().trim().min(1).max(32).optional(),
      }),
    },
    ({ tag }) => ({
      messages: [
        {
          role: "user" as const,
          content: {
            type: "text" as const,
            text: `Summarize my Stockroom account notes${tag ? ` with tag "${tag}"` : ""} using list_notes.`,
          },
        },
      ],
    }),
  );

  return server;
}

function unauthorizedResponse(origin: string, message: string): Response {
  const resourceMetadataUrl = `${origin}/.well-known/oauth-protected-resource`;
  return new Response(JSON.stringify({ error: "unauthorized", message }), {
    status: 401,
    headers: {
      "Content-Type": "application/json",
      "WWW-Authenticate": `Bearer resource_metadata="${resourceMetadataUrl}"${message.startsWith("Missing") ? "" : ', error="invalid_token"'}`,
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

    if (url.pathname.startsWith("/api/auth")) {
      return auth.handler(request);
    }

    // Pages Better Auth's OAuth provider sends people to when an AI client connects.
    if (url.pathname === "/sign-in") return signInPage();
    if (url.pathname === "/consent") return consentPage();

    if (url.pathname === "/mcp") {
      let caller: CallerContext;
      try {
        caller = await resolveCallerContext(request, env);
      } catch (err) {
        const message =
          err instanceof UnauthorizedError ? err.message : "Unauthorized";
        return unauthorizedResponse(origin, message);
      }

      const handler = createMcpHandler(
        () =>
          createServer(env, caller, () => handler.notify.resourcesChanged()),
        { route: "/mcp" },
      );
      return handler(request, env, ctx);
    }

    if (url.pathname === "/health") {
      return Response.json({ status: "ok", service: "learn-mcp-step-04" });
    }

    return new Response("Not found. MCP endpoint is at /mcp.", { status: 404 });
  },
};
