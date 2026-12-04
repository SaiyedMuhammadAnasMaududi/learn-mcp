# Multi-Tenancy Decision Record (`TENANCY.md`)

## Isolation Models Compared

| Dimension | Shared Schema + RLS (Pool) | Schema per Tenant (Bridge) | Database per Tenant (Silo) |
| --- | --- | --- | --- |
| Isolation | `org_id` + forced Postgres RLS | Separate Postgres schema | Dedicated Neon database / branch |
| Cost | Lowest (one shared pool) | Medium | Higher (per-tenant compute/pool) |
| Migrations | Single migration run | Loops over N schemas | Loops over N databases |
| Noisy neighbour | Rate limits & quotas needed | Moderate | Isolated per database |
| Compliance | Standard SaaS | Better logical separation | Meets strict enterprise contracts |

## Decision for Stockroom

- **Default (`shared` tier):** Shared Neon Postgres tables with `ENABLE` + `FORCE ROW LEVEL SECURITY` and `set_config('app.tenant_id', $1, true)` inside `forTenant()`.
- **Enterprise (`enterprise` tier):** Dedicated Neon database routed via `HYPERDRIVE_ENTERPRISE` in `resolveTenantDb()`, running the exact same migrations and RLS policies.
- **Tenant context:** Always resolved once per request from the verified token and D1 `member` table—never from tool arguments.

## Test results

**Automated suite** (`npm test`, Workers runtime): `tests/tenancy/cross-tenant.test.ts`, 4 of 4 passing:

- KV keys and Durable Object names are prefixed with `org:<orgId>`
- a token for a company the user doesn't belong to gets `401`
- KV settings are isolated between a shared and an enterprise company, and a member (not an admin) can't change them
- after `remove_member`, the removed user's very next call gets `401`

**Live row-level security check** (`npm run db:rls-check`, against the real Neon databases, as the `stockroom_app` role the Workers use), run on 2026-12-04 against both the shared database (`neondb`) and the dedicated enterprise database (`neondb_enterprise`), 14 of 14 checks passing on each:

- `stockroom_app` exists and has no `BYPASSRLS`
- with no company set, `customers`, `categories`, `products`, `orders` and `order_items` each return 0 rows
- with company `org-demo` set, none of those tables shows another company's rows
- `org-demo` cannot insert a row that belongs to another company (`WITH CHECK`)
- a second company sees 0 of `org-demo`'s orders

**What this check found and fixed:** the Hyperdrive configs first connected as `neondb_owner`. On Neon that role belongs to `neon_superuser` and has `BYPASSRLS`, so row-level security was silently skipped. Both Hyperdrive configs now connect as `stockroom_app`, and the enterprise tier has its own database (`neondb_enterprise`, Hyperdrive `learn-mcp-enterprise-hd`) with the same migrations and policies.
