Live `/mcp` URL: https://learn-mcp-step-14.anas-fde.workers.dev/mcp

> **Done when:** `generate_sales_report`, `get_task_status`, and `cancel_task` wrap `SalesReportWorkflow` with tenant ownership checks, elicitation confirmation (`inputRequired`) for `fullHistory`, and the `TaskStatus` widget (`ui://stockroom/task-status.html`).

## Status (prepared 2026-12-04)

- **Tests:** `npm test`: 12 passed; `tsc --noEmit` clean. Dependencies are pinned to exact versions.
- **Live:** `https://learn-mcp-step-14.anas-fde.workers.dev/mcp` (`/health` returns 200).
- **Tasks support:** Client support from the [client support matrix](https://modelcontextprotocol.io/extensions/client-matrix), read on 2026-12-04: ChatGPT: Skills over MCP "Partial", Events "Webhook" only, Tasks blank. Claude (web and Desktop): blank for Skills, Tasks and Events (the page has no legend for a blank cell, so confirm in the client). Where a client lacks the extension, the plain tools still work.

### Still to do by you

- [x] Connect the URL above in Claude and in ChatGPT (sign in with OAuth) and save `claude.png` and `chatgpt.png` in this folder, showing a report task running and finishing (or a note on client support if it isn't available yet).
  - Screenshots added 2026-12-04: Both start a report task and poll `get_task_status`. ChatGPT then approved it and the task completed. The stale report status it reported was fixed afterwards.
- [ ] Commit this step in GitHub Desktop, tag `step-14-done`, push.

## Fixed after testing in Claude and ChatGPT (2026-12-04)

- **Claude saw only one-line summaries.** Claude passes only a tool's text to the model, while ChatGPT also reads `structuredContent`, so in Claude list tools answered "Found 5 orders" with no rows. `src/structured-text.ts` now also returns `structuredContent` as JSON text, as the MCP spec recommends, capped at 12,000 characters.
- **401 replies now say `error="invalid_token"`** in `WWW-Authenticate` when a token was sent (RFC 6750), so clients refresh the token instead of asking the user to sign in again. Refresh was tested and works, with and without `resource`.
- **Sign-up on `/sign-in`:** if creating an account ever doesn't continue the connection, the page now signs in with the same details, which does.
- **Widgets in Claude.** The server now declares the MCP Apps extension (`io.modelcontextprotocol/ui`) in its capabilities. Widget bundles are built in production mode with English-only zod, about 630 KB each instead of 890 KB.
- **Import status.** An import now ends as `completed` (or `failed` if no row succeeded) instead of staying `queued` or `processing`. `get_import_status` lists each failed row's reason and the failed count.
- **Report status after approval.** The report status lives in Workers KV, where reads can be up to a minute stale, so a check right after approval showed `waiting_approval`. Once the Workflow is complete, its output is used instead.
