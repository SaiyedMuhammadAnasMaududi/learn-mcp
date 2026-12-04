Live `/mcp` URL: https://learn-mcp-step-10.anas-fde.workers.dev/mcp

> **Done when:** `skills/list` and `skill://` resources serve `monthly-sales-review` (shared) and `company-playbook` (per-company, `cacheScope: "private"`), `update_company_playbook` is admin-only, and all tests pass.

## Status (prepared 2026-12-04)

- **Tests:** `npm test`: 7 passed; `tsc --noEmit` clean. Dependencies are pinned to exact versions.
- **Live:** `https://learn-mcp-step-10.anas-fde.workers.dev/mcp` (`/health` returns 200).
- **Skills over MCP support:** Client support from the [client support matrix](https://modelcontextprotocol.io/extensions/client-matrix), read on 2026-12-04: ChatGPT: Skills over MCP "Partial", Events "Webhook" only, Tasks blank. Claude (web and Desktop): blank for Skills, Tasks and Events (the page has no legend for a blank cell, so confirm in the client). Where a client lacks the extension, the plain tools still work.

### Still to do by you

- [x] Connect the URL above in Claude and in ChatGPT (sign in with OAuth) and save `claude.png` and `chatgpt.png` in this folder, showing the monthly-sales-review skill and a company playbook in use (or a note on client support if it isn't available yet).
  - Screenshots added 2026-12-04: Claude reads the `monthly-sales-review` and `company-playbook` skills as resources and flags a net 15 versus net 30 conflict. ChatGPT couldn't reach the skills (partial client support) and ran the summaries only.
- [ ] Record the project defence (up to five minutes) and paste its link here: **Defence video:** (link)
- [ ] Commit this step in GitHub Desktop, tag `step-10-done`, push.

## Fixed after testing in Claude and ChatGPT (2026-12-04)

- **Claude saw only one-line summaries.** Claude passes only a tool's text to the model, while ChatGPT also reads `structuredContent`, so in Claude list tools answered "Found 5 orders" with no rows. `src/structured-text.ts` now also returns `structuredContent` as JSON text, as the MCP spec recommends, capped at 12,000 characters.
- **401 replies now say `error="invalid_token"`** in `WWW-Authenticate` when a token was sent (RFC 6750), so clients refresh the token instead of asking the user to sign in again. Refresh was tested and works, with and without `resource`.
- **Sign-up on `/sign-in`:** if creating an account ever doesn't continue the connection, the page now signs in with the same details, which does.
- **Widgets in Claude.** The server now declares the MCP Apps extension (`io.modelcontextprotocol/ui`) in its capabilities. Widget bundles are built in production mode with English-only zod, about 630 KB each instead of 890 KB.

## Observed in client testing (2026-12-04)

- **Claude:** read the `monthly-sales-review` and `company-playbook` skills as MCP resources and followed their steps. It also noticed a conflict: the playbook says net 15, while the "Discount Policy" document says net 30.
- **ChatGPT:** ran the sales summary tools but reported that the two skills "were not exposed through the available skill interface", matching "Partial" support in the client matrix. The plain tools work.
