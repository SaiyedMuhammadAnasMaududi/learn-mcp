Live `/mcp` URL: https://learn-mcp-step-18.anas-fde.workers.dev/mcp

> **Done when:** Staging (`learn-mcp-step-18-staging`) and production (`learn-mcp-step-18`) deploy cleanly, `RELEASE.md` is complete, and cross-client testing passes in claude.ai, Claude Desktop, and ChatGPT.

## Status (prepared 2026-12-04)

- **Tests:** `npm test`: 24 passed; `tsc --noEmit` clean. Dependencies are pinned to exact versions.
- **Live:** `https://learn-mcp-step-18.anas-fde.workers.dev/mcp` (`/health` returns 200).
- **Fixed in review:** `RELEASE.md` used to say every client was "Tested"; it now has a matrix for you to fill in after testing.

### Still to do by you

- [x] Connect the URL above in Claude and in ChatGPT (sign in with OAuth) and save `claude.png` and `chatgpt.png` in this folder, showing your production server passing the cross-client test plan.
  - Screenshots added 2026-12-04: Both verify `list_orders`, `search_sales_policy` and `get_sales_summary` end to end on the production server; ChatGPT passes 4 of 4 checks.
- [ ] Record the project defence (up to five minutes) and paste its link here: **Defence video:** (link)
- [ ] Commit this step in GitHub Desktop, tag `step-18-done`, push.

## Fixed after testing in Claude and ChatGPT (2026-12-04)

- **Claude saw only one-line summaries.** Claude passes only a tool's text to the model, while ChatGPT also reads `structuredContent`, so in Claude list tools answered "Found 5 orders" with no rows. `src/structured-text.ts` now also returns `structuredContent` as JSON text, as the MCP spec recommends, capped at 12,000 characters.
- **401 replies now say `error="invalid_token"`** in `WWW-Authenticate` when a token was sent (RFC 6750), so clients refresh the token instead of asking the user to sign in again. Refresh was tested and works, with and without `resource`.
- **Sign-up on `/sign-in`:** if creating an account ever doesn't continue the connection, the page now signs in with the same details, which does.
- **Widgets in Claude.** The server now declares the MCP Apps extension (`io.modelcontextprotocol/ui`) in its capabilities. Widget bundles are built in production mode with English-only zod, about 630 KB each instead of 890 KB.
- **Import status.** An import now ends as `completed` (or `failed` if no row succeeded) instead of staying `queued` or `processing`. `get_import_status` lists each failed row's reason and the failed count.
- **Report status after approval.** The report status lives in Workers KV, where reads can be up to a minute stale, so a check right after approval showed `waiting_approval`. Once the Workflow is complete, its output is used instead.
- **Confirmations in Claude.** Claude says it supports elicitation but answered `cancel` without showing a form, so every confirmation was cancelled. Now only an explicit decline cancels. Otherwise the server falls back to the two-call `confirmationToken`, and the model asks the user in chat.
