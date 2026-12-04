Live `/mcp` URL: https://learn-mcp-step-11.anas-fde.workers.dev/mcp

> **Done when:** `UserState` Durable Object is named `org:<orgId>:user:<userId>`, `add_to_draft`, `view_draft`, `clear_draft`, and `submit_draft` work with per-user rate limits and 24-hour alarm cleanup.

## Status (prepared 2026-12-04)

- **Tests:** `npm test`: 8 passed; `tsc --noEmit` clean. Dependencies are pinned to exact versions.
- **Live:** `https://learn-mcp-step-11.anas-fde.workers.dev/mcp` (`/health` returns 200).

### Still to do by you

- [x] Connect the URL above in Claude and in ChatGPT (sign in with OAuth) and save `claude.png` and `chatgpt.png` in this folder, showing a draft order built over several messages and submitted, plus the rate-limit error,.
  - Screenshots added 2026-12-04: Claude builds a draft (5 rice and 2 oil) and submits it as ORD-FB1E38CA. ChatGPT builds the same draft; its submit failed because its company had no customers yet.
- [ ] Commit this step in GitHub Desktop, tag `step-11-done`, push.

## Fixed after testing in Claude and ChatGPT (2026-12-04)

- **Claude saw only one-line summaries.** Claude passes only a tool's text to the model, while ChatGPT also reads `structuredContent`, so in Claude list tools answered "Found 5 orders" with no rows. `src/structured-text.ts` now also returns `structuredContent` as JSON text, as the MCP spec recommends, capped at 12,000 characters.
- **401 replies now say `error="invalid_token"`** in `WWW-Authenticate` when a token was sent (RFC 6750), so clients refresh the token instead of asking the user to sign in again. Refresh was tested and works, with and without `resource`.
- **Sign-up on `/sign-in`:** if creating an account ever doesn't continue the connection, the page now signs in with the same details, which does.
- **Widgets in Claude.** The server now declares the MCP Apps extension (`io.modelcontextprotocol/ui`) in its capabilities. Widget bundles are built in production mode with English-only zod, about 630 KB each instead of 890 KB.
