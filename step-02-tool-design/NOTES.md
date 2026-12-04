Live `/mcp` URL: https://learn-mcp-step-02.anas-fde.workers.dev/mcp

> **Done when:** `list_notes`, `get_note`, `create_note`, and `delete_note` persist account notes in Workers KV, return structured output + annotations + recoverable errors, and work in Claude and ChatGPT.

## KV Namespace Setup

```bash
cd step-02-tool-design
npx wrangler kv namespace create NOTES
```
Paste the returned `id` into `wrangler.jsonc` under `kv_namespaces[0].id`.

## Why Workers KV (Not In-Memory Storage)

Cloudflare Workers run across many isolates and regions; module-level variables are wiped whenever an isolate recycles or a different isolate handles the next request. Storing notes in `env.NOTES` (Workers KV) ensures every isolate reads and writes the same shared store.

## Good Tool Design vs. Bad Tool Design (`src/bad-tool-example.ts`)

| Aspect | Bad (`do_note`) | Good (`list_notes`, `get_note`, `create_note`, `delete_note`) |
| --- | --- | --- |
| Granularity & naming | One vague polymorphic tool | Separate verb-noun tools with clear intent |
| Descriptions | Missing | Explains when to call each tool and how they relate |
| Input schema | Loose `z.string()` + `z.unknown()` | Tight Zod schemas (`uuid`, `enum`, `.min()`, `.max()`) |
| Annotations | None | `readOnlyHint` on reads, `destructiveHint` on `delete_note` |
| Errors | Throws opaque `Error` | Returns `isError: true` telling the model to call `list_notes` |

## Five Test Prompts for Claude & ChatGPT

1. "Save a pricing note for Karachi Foods: called Ali, wants a price list on Friday, tagged friday and vip."
2. "List all pricing notes tagged vip."
3. "Show me the full details of that Karachi Foods note."
4. "Get the note with ID 00000000-0000-4000-8000-000000000000." (verifies recoverable error)
5. "Delete the Karachi Foods note we just created." (verifies `destructiveHint` confirmation)

## Status (prepared 2026-12-04)

- **Tests:** `npm test`: 3 passed; `tsc --noEmit` clean. Dependencies are pinned to exact versions.
- **Live:** `https://learn-mcp-step-02.anas-fde.workers.dev/mcp` (`/health` returns 200).

### Still to do by you

- [x] Connect the URL above in Claude and in ChatGPT (no auth) and save `claude.png` and `chatgpt.png` in this folder, showing the model choosing the right notes tool.
  - Screenshots added 2026-12-04: Claude and ChatGPT create a Karachi Foods pricing note and list the `vip` notes.
- [ ] Commit this step in GitHub Desktop, tag `step-02-done`, push.
