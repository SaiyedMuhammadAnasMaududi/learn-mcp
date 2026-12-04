Live `/mcp` URL: https://learn-mcp-step-12.anas-fde.workers.dev/mcp

> **Done when:** `order-imports` and `order-imports-dlq` queues are created, `0005_imports_table.sql` is applied, `bulk_import_orders` / `get_import_status` work, and the consumer re-checks D1 membership before each write.

## File Uploads Note

Today `bulk_import_orders` accepts small CSV text in the tool call. Once MCP's File Uploads extension is supported by clients, the tool can return a pre-signed R2 upload URL under `org:<orgId>:imports/<importId>.csv` so large CSVs bypass the model's context window.

## Status (prepared 2026-12-04)

- **Tests:** `npm test`: 10 passed; `tsc --noEmit` clean. Dependencies are pinned to exact versions.
- **Live:** `https://learn-mcp-step-12.anas-fde.workers.dev/mcp` (`/health` returns 200).

### Still to do by you

- [x] Connect the URL above in Claude and in ChatGPT (sign in with OAuth) and save `claude.png` and `chatgpt.png` in this folder, showing a bulk import being started and its status (including failed rows).
  - Screenshots added 2026-12-04: Both queue the 3-row CSV import and check its status. These were taken before the status fix; imports now end as `completed` or `failed` and list each failed row's reason.
- [ ] Commit this step in GitHub Desktop, tag `step-12-done`, push.

## Fixed after testing in Claude and ChatGPT (2026-12-04)

- **Claude saw only one-line summaries.** Claude passes only a tool's text to the model, while ChatGPT also reads `structuredContent`, so in Claude list tools answered "Found 5 orders" with no rows. `src/structured-text.ts` now also returns `structuredContent` as JSON text, as the MCP spec recommends, capped at 12,000 characters.
- **401 replies now say `error="invalid_token"`** in `WWW-Authenticate` when a token was sent (RFC 6750), so clients refresh the token instead of asking the user to sign in again. Refresh was tested and works, with and without `resource`.
- **Sign-up on `/sign-in`:** if creating an account ever doesn't continue the connection, the page now signs in with the same details, which does.
- **Widgets in Claude.** The server now declares the MCP Apps extension (`io.modelcontextprotocol/ui`) in its capabilities. Widget bundles are built in production mode with English-only zod, about 630 KB each instead of 890 KB.
- **Import status.** An import now ends as `completed` (or `failed` if no row succeeded) instead of staying `queued` or `processing`. `get_import_status` lists each failed row's reason and the failed count.
