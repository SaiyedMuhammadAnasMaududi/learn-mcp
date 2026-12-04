import {
  McpServer,
  ResourceNotFoundError,
  ResourceTemplate,
} from "@modelcontextprotocol/server";
import { createMcpHandler } from "agents/mcp/server";
import { z } from "zod";
import {
  createNote,
  deleteNote,
  getNote,
  listNotes,
  type NoteCategory,
} from "./notes.js";

const NoteCategorySchema = z.enum(["call", "follow_up", "pricing", "general"]);

const NoteSchema = z.object({
  id: z.string(),
  accountName: z.string(),
  category: NoteCategorySchema,
  body: z.string(),
  tags: z.array(z.string()),
  createdAt: z.string(),
});

function createServer(
  kv: KVNamespace,
  onResourcesChanged: () => void,
): McpServer {
  const server = new McpServer({
    name: "learn-mcp-step-03",
    version: "0.1.0",
  });

  // Tools (model-controlled)
  server.registerTool(
    "list_notes",
    {
      title: "List Account Notes",
      description:
        "List saved Stockroom sales account notes, newest first. Optionally filter by category or tag.",
      inputSchema: z.object({
        category: NoteCategorySchema.optional().describe(
          "Filter notes by category: 'call', 'follow_up', 'pricing', or 'general'.",
        ),
        tag: z
          .string()
          .trim()
          .min(1)
          .max(32)
          .optional()
          .describe("Filter notes matching this exact tag (case-insensitive)."),
        limit: z
          .number()
          .int()
          .min(1)
          .max(50)
          .optional()
          .describe("Maximum number of notes to return (1-50). Defaults to 20."),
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
      const notes = await listNotes(kv, {
        category: category as NoteCategory | undefined,
        tag,
        limit: limit ?? 20,
      });

      const summary =
        notes.length === 0
          ? "No matching account notes found."
          : `Found ${notes.length} account note(s): ${notes
              .map((n) => `[${n.id}] ${n.accountName} (${n.category})`)
              .join("; ")}`;

      return {
        content: [{ type: "text", text: summary }],
        structuredContent: { count: notes.length, notes },
      };
    },
  );

  server.registerTool(
    "get_note",
    {
      title: "Get Account Note",
      description:
        "Fetch the full details of a single account note by its UUID. Use list_notes first if you do not have the exact note ID.",
      inputSchema: z.object({
        id: z
          .string()
          .uuid("Provide a valid note UUID (call list_notes to find IDs).")
          .describe("The UUID of the account note to retrieve."),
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
      const note = await getNote(kv, id);
      if (!note) {
        return {
          isError: true,
          content: [
            {
              type: "text",
              text: `No note found with ID "${id}". Call list_notes to see available note IDs.`,
            },
          ],
        };
      }

      return {
        content: [
          {
            type: "text",
            text: `Note ${note.id} for ${note.accountName} [${note.category}]: ${note.body}`,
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
        "Create and persist a new sales rep account note in Workers KV.",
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
      const note = await createNote(kv, {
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
            text: `Saved note ${note.id} for ${note.accountName} (${note.category}).`,
          },
        ],
        structuredContent: { note },
      };
    },
  );

  server.registerTool(
    "delete_note",
    {
      title: "Delete Account Note",
      description:
        "Permanently delete an account note by its UUID. Always confirm with the user or check the note before deleting.",
      inputSchema: z.object({
        id: z
          .string()
          .uuid("Provide a valid note UUID (call list_notes to find IDs)."),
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
      const deleted = await deleteNote(kv, id);
      if (!deleted) {
        return {
          isError: true,
          content: [
            {
              type: "text",
              text: `Cannot delete: no note exists with ID "${id}". Call list_notes to verify the ID.`,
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

  // Resources (application/user-controlled)
  server.registerResource(
    "account-note",
    new ResourceTemplate("note://{id}", {
      list: async () => {
        const notes = await listNotes(kv, { limit: 100 });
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
      description: "Read-only Stockroom sales account note by ID.",
      mimeType: "text/plain",
    },
    async (uri, variables) => {
      const rawId = variables.id;
      const id = Array.isArray(rawId) ? rawId[0] : rawId;
      if (!id) {
        throw new ResourceNotFoundError(`Invalid note URI: ${uri.href}`);
      }
      const note = await getNote(kv, id);
      if (!note) {
        throw new ResourceNotFoundError(`Note not found: ${uri.href}`);
      }
      const text = [
        `Account: ${note.accountName}`,
        `Category: ${note.category}`,
        `Tags: ${note.tags.length > 0 ? note.tags.join(", ") : "none"}`,
        `Created: ${note.createdAt}`,
        "",
        note.body,
      ].join("\n");

      return {
        contents: [
          {
            uri: uri.href,
            mimeType: "text/plain",
            text,
          },
        ],
      };
    },
  );

  // Prompts (user-controlled)
  server.registerPrompt(
    "summarize_notes",
    {
      title: "Summarize Account Notes",
      description:
        "Prepare a concise weekly summary of Stockroom account notes, optionally filtered by tag.",
      argsSchema: z.object({
        tag: z
          .string()
          .trim()
          .min(1)
          .max(32)
          .optional()
          .describe("Optional tag to filter the summary (e.g. 'vip')."),
      }),
    },
    ({ tag }) => {
      const filterText = tag
        ? `filtered to tag "${tag}"`
        : "across all accounts";
      return {
        messages: [
          {
            role: "user" as const,
            content: {
              type: "text" as const,
              text: [
                `Summarize my Stockroom sales account notes ${filterText}.`,
                `Use the \`list_notes\` tool${tag ? ` with tag="${tag}"` : ""} (and attach or read relevant \`note://{id}\` resources for full context).`,
                "Group the summary by account, highlight pending follow-ups and pricing requests, and list concrete next actions.",
              ].join("\n"),
            },
          },
        ],
      };
    },
  );

  return server;
}

export default {
  async fetch(
    request: Request,
    env: Env,
    ctx: ExecutionContext,
  ): Promise<Response> {
    const url = new URL(request.url);

    if (url.pathname === "/mcp") {
      const handler = createMcpHandler(
        () => createServer(env.NOTES, () => handler.notify.resourcesChanged()),
        { route: "/mcp" },
      );
      return handler(request, env, ctx);
    }

    if (url.pathname === "/health") {
      return Response.json({ status: "ok", service: "learn-mcp-step-03" });
    }

    return new Response("Not found. MCP endpoint is at /mcp.", { status: 404 });
  },
};
