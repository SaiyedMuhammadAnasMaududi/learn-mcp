import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";

/**
 * Deliberately badly designed tool for comparison in NOTES.md.
 * Problems:
 * - Vague name (`do_note`) mixes create/get/delete into one polymorphic action.
 * - No description, so the model has to guess when and how to call it.
 * - Loose schema (`payload: z.unknown()`) with no length limits or enums.
 * - No tool annotations (`readOnlyHint` / `destructiveHint`), so the host
 *   cannot tell whether the call is safe or destructive.
 * - Throws an opaque Error instead of returning a recoverable `isError` result.
 */
export function registerBadToolExample(server: McpServer): void {
  server.registerTool(
    "do_note",
    {
      inputSchema: z.object({
        action: z.string(),
        payload: z.unknown().optional(),
      }),
    },
    async () => {
      throw new Error("failed");
    },
  );
}
