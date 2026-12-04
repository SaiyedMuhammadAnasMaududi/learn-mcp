Live `/mcp` URL: https://learn-mcp-step-17.anas-fde.workers.dev/mcp

> **Done when:** All unit, integration, security, and cross-tenant tests pass in Workers runtime, `evals/tool-selection.json` (30 prompts) validates via `npm run evals`, OpenTelemetry-style tracing is wired in `src/telemetry.ts`, and `OBSERVABILITY.md` is complete.

## Status (prepared 2026-12-04)

- **Tests:** `npm test`: 24 passed; `tsc --noEmit` clean. Dependencies are pinned to exact versions.
- **Live:** `https://learn-mcp-step-17.anas-fde.workers.dev/mcp` (`/health` returns 200).
- **Added in review:** CI at `.github/workflows/ci.yml` runs every step's typecheck and tests (cross-tenant suites included) on every push. `scripts/run-evals.ts` now uses `@anthropic-ai/sdk` with `claude-opus-5-5`, passes `MCP_AUTH_TOKEN` to the MCP connector, and writes results to `evals/results/`.
- **Eval results (checklist item):** **(you)** run `ant auth login` (or set `ANTHROPIC_API_KEY`), then `MCP_SERVER_URL=<this /mcp URL> MCP_AUTH_TOKEN=<test user's access token> npm run evals`, commit the file in `evals/results/`, and add your manual-pass notes for Claude and ChatGPT in `evals/manual-pass.md`.

### Still to do by you

- [x] Connect the URL above in Claude and in ChatGPT (sign in with OAuth) and save `claude.png` and `chatgpt.png` in this folder, showing passing CI (the Actions tab), your eval results, and a trace of a tool call from Claude or ChatGPT.
  - Screenshots added 2026-12-04: Both run `list_orders` and `get_sales_summary` by month (ChatGPT renders the table and chart widgets). CI and evals are covered in `.github/workflows/ci.yml` and `npm run evals`.
- [ ] Commit this step in GitHub Desktop, tag `step-17-done`, push.

## Fixed after testing in Claude and ChatGPT (2026-12-04)

- **Claude saw only one-line summaries.** Claude passes only a tool's text to the model, while ChatGPT also reads `structuredContent`, so in Claude list tools answered "Found 5 orders" with no rows. `src/structured-text.ts` now also returns `structuredContent` as JSON text, as the MCP spec recommends, capped at 12,000 characters.
- **401 replies now say `error="invalid_token"`** in `WWW-Authenticate` when a token was sent (RFC 6750), so clients refresh the token instead of asking the user to sign in again. Refresh was tested and works, with and without `resource`.
- **Sign-up on `/sign-in`:** if creating an account ever doesn't continue the connection, the page now signs in with the same details, which does.
- **Widgets in Claude.** The server now declares the MCP Apps extension (`io.modelcontextprotocol/ui`) in its capabilities. Widget bundles are built in production mode with English-only zod, about 630 KB each instead of 890 KB.
- **Import status.** An import now ends as `completed` (or `failed` if no row succeeded) instead of staying `queued` or `processing`. `get_import_status` lists each failed row's reason and the failed count.
- **Report status after approval.** The report status lives in Workers KV, where reads can be up to a minute stale, so a check right after approval showed `waiting_approval`. Once the Workflow is complete, its output is used instead.
- **Confirmations in Claude.** Claude says it supports elicitation but answered `cancel` without showing a form, so every confirmation was cancelled. Now only an explicit decline cancels. Otherwise the server falls back to the two-call `confirmationToken`, and the model asks the user in chat.
