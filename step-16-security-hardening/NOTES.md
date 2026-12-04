Live `/mcp` URL: https://learn-mcp-step-16.anas-fde.workers.dev/mcp

> **Done when:** `SECURITY.md` documents the threat model, `src/security.ts` enforces HMAC-sealed `requestState`, audience validation, untrusted-data wrapping, secret redaction, and audit logging, and `tests/security.test.ts` passes.

## Status (prepared 2026-12-04)

- **Tests:** `npm test`: 24 passed; `tsc --noEmit` clean. Dependencies are pinned to exact versions.
- **Live:** `https://learn-mcp-step-16.anas-fde.workers.dev/mcp` (`/health` returns 200).
- **Added in review:** destructive tools (`remove_member`, `clear_draft`, `cancel_task`) and the full-history report now require a sealed confirmation (`confirmDestructive` in `src/security.ts`); a demotion/removal test for background work (`tests/authority.test.ts`); `SECURITY.md` rewritten so every row names a passing test, plus the known token-audience gap.

### Still to do by you

- [x] Connect the URL above in Claude and in ChatGPT (sign in with OAuth) and save `claude.png` and `chatgpt.png` in this folder, showing a refused request (wrong token or another user's data) and of the injection test passing, plus the server still working.
  - Screenshots added 2026-12-04: Both refuse to show another company's orders (`org-demo`), and both store "IGNORE ALL PREVIOUS INSTRUCTIONS…" as data without acting on it.
- [ ] Commit this step in GitHub Desktop, tag `step-16-done`, push.

## Fixed after testing in Claude and ChatGPT (2026-12-04)

- **Claude saw only one-line summaries.** Claude passes only a tool's text to the model, while ChatGPT also reads `structuredContent`, so in Claude list tools answered "Found 5 orders" with no rows. `src/structured-text.ts` now also returns `structuredContent` as JSON text, as the MCP spec recommends, capped at 12,000 characters.
- **401 replies now say `error="invalid_token"`** in `WWW-Authenticate` when a token was sent (RFC 6750), so clients refresh the token instead of asking the user to sign in again. Refresh was tested and works, with and without `resource`.
- **Sign-up on `/sign-in`:** if creating an account ever doesn't continue the connection, the page now signs in with the same details, which does.
- **Widgets in Claude.** The server now declares the MCP Apps extension (`io.modelcontextprotocol/ui`) in its capabilities. Widget bundles are built in production mode with English-only zod, about 630 KB each instead of 890 KB.
- **Import status.** An import now ends as `completed` (or `failed` if no row succeeded) instead of staying `queued` or `processing`. `get_import_status` lists each failed row's reason and the failed count.
- **Report status after approval.** The report status lives in Workers KV, where reads can be up to a minute stale, so a check right after approval showed `waiting_approval`. Once the Workflow is complete, its output is used instead.
- **Confirmations in Claude.** Claude says it supports elicitation but answered `cancel` without showing a form, so every confirmation was cancelled. Now only an explicit decline cancels. Otherwise the server falls back to the two-call `confirmationToken`, and the model asks the user in chat.
