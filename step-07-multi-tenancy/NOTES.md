Live `/mcp` URL: https://learn-mcp-step-07.anas-fde.workers.dev/mcp

> **Done when:** `TENANCY.md` documents the pool/silo decision, `resolveTenantContext()` + `resolveTenantDb()` route shared vs. enterprise tenants, company settings & membership tools work, and `tests/tenancy/cross-tenant.test.ts` passes.

## Setup Notes

- Create `SETTINGS` KV namespace (`npx wrangler kv namespace create SETTINGS`) and paste its ID in `wrangler.jsonc`.
- Create `HYPERDRIVE` (branch `step-07`) and `HYPERDRIVE_ENTERPRISE` (dedicated enterprise Neon branch/project), both with `--caching-disabled=true`.
- Apply `db/migrate.ts` to both the shared and enterprise databases.

## Status (prepared 2026-12-04)

- **Tests:** `npm test`: 4 passed; `tsc --noEmit` clean. Dependencies are pinned to exact versions.
- **Live:** `https://learn-mcp-step-07.anas-fde.workers.dev/mcp` (`/health` returns 200).
- **Fixed in review:** the enterprise tier pointed at the capstone database (no sales tables). It now has its own database, `neondb_enterprise`, migrated with the same files, behind Hyperdrive `learn-mcp-enterprise-hd`. Live RLS check: 14/14 on both databases (see `TENANCY.md`). New script: `npm run db:rls-check`.

### Still to do by you

- [x] Connect the URL above in Claude and in ChatGPT (sign in with OAuth) and save `claude.png` and `chatgpt.png` in this folder, showing two users in different companies each seeing only their own data, and of a cross-company request being refused,.
  - Screenshots added 2026-12-04: Both list the company, read settings and change `defaultPageSize` to 15. Two different companies (Claude: 1e3df27c…, ChatGPT: anas's Company c6dfd0c0…) each see only their own data.
- [ ] Commit this step in GitHub Desktop, tag `step-07-done`, push.

## Fixed after testing in Claude and ChatGPT (2026-12-04)

- **Claude saw only one-line summaries.** Claude passes only a tool's text to the model, while ChatGPT also reads `structuredContent`, so in Claude list tools answered "Found 5 orders" with no rows. `src/structured-text.ts` now also returns `structuredContent` as JSON text, as the MCP spec recommends, capped at 12,000 characters.
- **401 replies now say `error="invalid_token"`** in `WWW-Authenticate` when a token was sent (RFC 6750), so clients refresh the token instead of asking the user to sign in again. Refresh was tested and works, with and without `resource`.
- **Sign-up on `/sign-in`:** if creating an account ever doesn't continue the connection, the page now signs in with the same details, which does.
