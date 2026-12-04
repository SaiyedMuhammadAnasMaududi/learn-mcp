# Release checklist: Stockroom Inventory (`RELEASE.md`)

## Environments

| Environment | Worker | URL | Data |
| --- | --- | --- | --- |
| Staging | `learn-mcp-step-21-staging` | `https://learn-mcp-step-21-staging.anas-fde.workers.dev/mcp` | Same bindings as production in this bootcamp (a paying client would get its own Neon branch and D1 for staging) |
| Production | `learn-mcp-step-21` | `https://learn-mcp-step-21.anas-fde.workers.dev/mcp` | Neon `capstone` branch through Hyperdrive as `stockroom_app`; D1 `learn-mcp-auth` |

## Before every release

1. CI is green on the commit (`.github/workflows/ci.yml`: typecheck, tests including the cross-tenant suite, eval file check).
2. Locally: `npm run typecheck && npm test`.
3. Neon migrations applied to the capstone branch: `DATABASE_URL=<owner URL> npm run db:migrate`.
4. Live isolation check passes: `DATABASE_URL=<owner URL> npm run db:rls-check` (14 of 14).
5. Deploy staging: `npm run deploy:staging`, then check `/health` and connect the staging `/mcp` URL in Claude.
6. Smoke test on staging: list stock levels, open the dashboard, create a PO, approve it (confirmation appears), receive it, see stock go up.
7. Deploy production: `npm run deploy`.
8. Repeat the smoke test on production in Claude and in ChatGPT.
9. Optional: run the live tool-selection eval (`npm run evals` with `MCP_SERVER_URL` and `MCP_AUTH_TOKEN` for a test user) and commit the file it writes to `evals/results/`.

## Rollback

- See recent versions: `npx wrangler deployments list`.
- Roll the Worker back to the previous version: `npx wrangler rollback` (or `npx wrangler rollback <version-id>`).
- Migrations only ever add (new tables or columns, `IF NOT EXISTS`), so the previous Worker version still runs against the newer schema. A migration that removes or renames something must ship in two releases: first stop using it, then remove it.
- If a release leaked data across companies: roll back first, then rotate `BETTER_AUTH_SECRET` (`npx wrangler secret put BETTER_AUTH_SECRET`), which also voids every outstanding confirmation token.
