import { McpServer } from "@modelcontextprotocol/server";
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

function createServer(kv: KVNamespace): McpServer {
  const server = new McpServer({
    name: "learn-mcp-step-02",
    version: "0.1.0",
  });

  server.registerTool(
    "list_notes",
    {
      title: "List Account Notes",
      description:
        "List saved Stockroom sales account notes, newest first. Optionally filter by category ('call', 'follow_up', 'pricing', 'general') or tag, and cap the number of results. Use this before get_note or delete_note when you do not yet know a note's ID.",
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
        "Create and persist a new sales rep account note in Workers KV. Use this whenever a rep wants to log a call, follow-up, pricing request, or general note for a customer account.",
      inputSchema: z.object({
        accountName: z
          .string()
          .trim()
          .min(1, "Account name is required.")
          .max(120, "Account name must be 120 characters or fewer.")
          .describe("Customer or prospect company name, e.g. 'Karachi Foods'."),
        category: NoteCategorySchema.default("general").describe(
          "Note category: 'call', 'follow_up', 'pricing', or 'general'.",
        ),
        body: z
          .string()
          .trim()
          .min(1, "Note body is required.")
          .max(2000, "Note body must be 2000 characters or fewer.")
          .describe("The note content summarizing the interaction or next step."),
        tags: z
          .array(z.string().trim().min(1).max(32))
          .max(10)
          .default([])
          .describe("Optional short tags for filtering, e.g. ['friday', 'vip']."),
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
        "Permanently delete an account note by its UUID. Always confirm with the user or check the note with get_note/list_notes before deleting.",
      inputSchema: z.object({
        id: z
          .string()
          .uuid("Provide a valid note UUID (call list_notes to find IDs).")
          .describe("The UUID of the account note to delete."),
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

      return {
        content: [{ type: "text", text: `Deleted note ${id}.` }],
        structuredContent: { deleted: true, id },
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
      const handler = createMcpHandler(() => createServer(env.NOTES), {
        route: "/mcp",
      });
      return handler(request, env, ctx);
    }

    if (url.pathname === "/health") {
      return Response.json({ status: "ok", service: "learn-mcp-step-02" });
    }

    return new Response("Not found. MCP endpoint is at /mcp.", { status: 404 });
  },
};
