Live `/mcp` URL: https://learn-mcp-step-09.anas-fde.workers.dev/mcp

> **Done when:** `npm run build:widgets` bundles `OrdersTable`, `SalesChart`, and `OrderForm` into self-contained `ui://` HTML resources using `@modelcontextprotocol/ext-apps`, and `list_orders`, `get_sales_summary`, and `open_order_form` render them in Claude and ChatGPT.

## Status (prepared 2026-12-04)

- **Tests:** `npm test`: 6 passed; `tsc --noEmit` clean. Dependencies are pinned to exact versions.
- **Live:** `https://learn-mcp-step-09.anas-fde.workers.dev/mcp` (`/health` returns 200).

### Still to do by you

- [x] Connect the URL above in Claude and in ChatGPT (sign in with OAuth) and save `claude.png` and `chatgpt.png` in this folder, showing a React widget (table, chart or form) rendering in the chat.
  - Screenshots added 2026-12-04: ChatGPT renders the orders table, revenue chart and order form widgets. Claude ran the same three tools; widget rendering in Claude was fixed afterwards (the server now declares the MCP Apps extension).
- [ ] Commit this step in GitHub Desktop, tag `step-09-done`, push.

## Fixed after testing in Claude and ChatGPT (2026-12-04)

- **Claude saw only one-line summaries.** Claude passes only a tool's text to the model, while ChatGPT also reads `structuredContent`, so in Claude list tools answered "Found 5 orders" with no rows. `src/structured-text.ts` now also returns `structuredContent` as JSON text, as the MCP spec recommends, capped at 12,000 characters.
- **401 replies now say `error="invalid_token"`** in `WWW-Authenticate` when a token was sent (RFC 6750), so clients refresh the token instead of asking the user to sign in again. Refresh was tested and works, with and without `resource`.
- **Sign-up on `/sign-in`:** if creating an account ever doesn't continue the connection, the page now signs in with the same details, which does.
- **Widgets in Claude.** The server now declares the MCP Apps extension (`io.modelcontextprotocol/ui`) in its capabilities. Widget bundles are built in production mode with English-only zod, about 630 KB each instead of 890 KB.
