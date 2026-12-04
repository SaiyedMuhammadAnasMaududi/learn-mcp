Live `/mcp` URL: https://learn-mcp-step-19.anas-fde.workers.dev/mcp

> **Done when:** `SalesDashboard` (`ui://stockroom/sales-dashboard.html`) and `get_sales_dashboard` compose Neon KPIs, recent orders, and `UserState` draft items from user intent, and all tests pass.

## Retrospective: Generative UI vs. Fixed UI

- **Where Generative UI helps:** Ad-hoc executive questions ("give me an overview before Monday's meeting"), combining KPIs + recent orders + draft state without forcing users through multi-tab navigation.
- **Where Fixed UI is better:** High-frequency, repetitive data entry (e.g. warehouse barcode scanning or bulk invoice reconciliation) where muscle memory and deterministic keyboard shortcuts beat conversational layout.

## Status (prepared 2026-12-04)

- **Tests:** `npm test`: 24 passed; `tsc --noEmit` clean. Dependencies are pinned to exact versions.
- **Live:** `https://learn-mcp-step-19.anas-fde.workers.dev/mcp` (`/health` returns 200).

### Still to do by you

- [x] Connect the URL above in Claude and in ChatGPT (sign in with OAuth) and save `claude.png` and `chatgpt.png` in this folder, showing two different intents producing two different dashboard widgets.
  - Screenshots added 2026-12-04: ChatGPT renders the overview dashboard widget; Claude opens the overview, then the revenue trend (two intents, two views).
- [ ] Commit this step in GitHub Desktop, tag `step-19-done`, push.

## Fixed after testing in Claude and ChatGPT (2026-12-04)

- **Claude saw only one-line summaries.** Claude passes only a tool's text to the model, while ChatGPT also reads `structuredContent`, so in Claude list tools answered "Found 5 orders" with no rows. `src/structured-text.ts` now also returns `structuredContent` as JSON text, as the MCP spec recommends, capped at 12,000 characters.
- **401 replies now say `error="invalid_token"`** in `WWW-Authenticate` when a token was sent (RFC 6750), so clients refresh the token instead of asking the user to sign in again. Refresh was tested and works, with and without `resource`.
- **Sign-up on `/sign-in`:** if creating an account ever doesn't continue the connection, the page now signs in with the same details, which does.
- **Widgets in Claude.** The server now declares the MCP Apps extension (`io.modelcontextprotocol/ui`) in its capabilities. Widget bundles are built in production mode with English-only zod, about 630 KB each instead of 890 KB.
- **Import status.** An import now ends as `completed` (or `failed` if no row succeeded) instead of staying `queued` or `processing`. `get_import_status` lists each failed row's reason and the failed count.
- **Report status after approval.** The report status lives in Workers KV, where reads can be up to a minute stale, so a check right after approval showed `waiting_approval`. Once the Workflow is complete, its output is used instead.
- **Confirmations in Claude.** Claude says it supports elicitation but answered `cancel` without showing a form, so every confirmation was cancelled. Now only an explicit decline cancels. Otherwise the server falls back to the two-call `confirmationToken`, and the model asks the user in chat.
