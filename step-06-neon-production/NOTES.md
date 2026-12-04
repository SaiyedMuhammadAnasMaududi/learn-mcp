Live `/mcp` URL: https://learn-mcp-step-06.anas-fde.workers.dev/mcp

> **Done when:** Neon branch `step-06` has `0003_rls_and_roles.sql` applied, Hyperdrive (query caching OFF) pools connections as `stockroom_app` (no `BYPASSRLS`), `list_orders`, `get_sales_summary`, and `create_order` run inside `forTenant()`, and the data matrix passes.

## Hyperdrive & Neon Branch Setup

```bash
cd step-06-neon-production
npx neon@latest branches create --name step-06 --parent step-05 --project-id fragrant-fire-02189025
npx wrangler hyperdrive create stockroom-step-06 --connection-string="<step-06-stockroom_app-url>" --caching-disabled=true
# Paste the returned Hyperdrive ID into wrangler.jsonc
npm run db:migrate
```

## Why Query Caching Must Be Off

Hyperdrive's query cache does not key on `current_setting('app.tenant_id', true)`. Leaving it on could serve Company A's cached `SELECT` result to Company B. Setting `--caching-disabled=true` keeps pooling active while guaranteeing every query runs inside `forTenant()` with `set_config('app.tenant_id', $1, true)`.

## Status (prepared 2026-12-04)

- **Tests:** `npm test`: 3 passed; `tsc --noEmit` clean. Dependencies are pinned to exact versions.
- **Live:** `https://learn-mcp-step-06.anas-fde.workers.dev/mcp` (`/health` returns 200).
- **Fixed in review:** Hyperdrive `learn-mcp-sales-hd` used to connect as `neondb_owner`, which has `BYPASSRLS` on Neon, so RLS was skipped. It now connects as `stockroom_app`. Check it live with `DATABASE_URL=<owner URL> npm run db:rls-check` from step 07 on.

### Still to do by you

- [x] Connect the URL above in Claude and in ChatGPT (sign in with OAuth) and save `claude.png` and `chatgpt.png` in this folder, showing paging through orders and creating an order.
  - Screenshots added 2026-12-04: Claude pages through orders (limit 5 plus next page) and creates ORD-23D7CECF. ChatGPT's company had no data yet, so its order for `cust-kf` failed with a clear "customer not found" error.
- [ ] Commit this step in GitHub Desktop, tag `step-06-done`, push.

## Fixed after testing in Claude and ChatGPT (2026-12-04)

- **Claude saw only one-line summaries.** Claude passes only a tool's text to the model, while ChatGPT also reads `structuredContent`, so in Claude list tools answered "Found 5 orders" with no rows. `src/structured-text.ts` now also returns `structuredContent` as JSON text, as the MCP spec recommends, capped at 12,000 characters.
- **401 replies now say `error="invalid_token"`** in `WWW-Authenticate` when a token was sent (RFC 6750), so clients refresh the token instead of asking the user to sign in again. Refresh was tested and works, with and without `resource`.
- **Sign-up on `/sign-in`:** if creating an account ever doesn't continue the connection, the page now signs in with the same details, which does.
