# Security Threat Model (`SECURITY.md`)

Each row is a threat, the fix in the code, and the test that proves it. Every listed test passes (`npm test`).

## Threats and fixes

| Threat | Fix | Proof |
| --- | --- | --- |
| Cross-tenant read by guessing IDs (an order, task, import or report ID from another company) | The company comes only from the verified token (`resolveTenantContext`); every Neon query runs in `forTenant()`, which sets `app.tenant_id` per transaction under `FORCE ROW LEVEL SECURITY`; KV lookups use `org:<orgId>:` keys and re-check `meta.orgId` | `tests/tenancy/cross-tenant.test.ts`, `tests/tasks.test.ts` ("isolates"), live: `npm run db:rls-check` |
| Injected company names (a tool argument or prompt that says "act for org-b") | No tool, resource or prompt accepts a company or user ID for the caller; the upgrade and confirmation helpers bind to `tenant.orgId` | `tests/tenancy/cross-tenant.test.ts` ("blocks switching to a company the user does not belong to"), `tests/confirmation.test.ts` |
| Shared caches handing one company's answer to another | Per-company skills are listed with `cacheScope: "private"`; KV keys, Durable Object names and log fields start with `org:<orgId>` | `tests/skills.test.ts` (each company sees only its own playbook), `tests/tenancy/cross-tenant.test.ts` ("prefixes KV keys and Durable Object names"); `cacheScope: "private"` is set in `src/skills.ts` but not tested |
| Worker connects as a role that skips RLS | Hyperdrive connects as `stockroom_app` (`NOBYPASSRLS`, least grants), never as `neondb_owner`, which on Neon has `BYPASSRLS` | live: `npm run db:rls-check` (role has no BYPASSRLS; no tenant = 0 rows; no cross-company rows; cross-company insert refused) |
| Destructive action run without the user's consent, or a confirmation replayed by someone else | `confirmDestructive()` gates `remove_member`, `clear_draft`, `cancel_task` and full-history `generate_sales_report`: `input_required` + form elicitation for capable clients, a two-call `confirmationToken` fallback otherwise; both carry an HMAC-sealed state bound to company, user, tool, arguments and a 5-minute expiry, verified in constant time; no secret = fail closed | `tests/confirmation.test.ts` (other user, other company, other args, other tool, expired, tampered, declined, no secret) |
| Stale authority in background work (a removed or demoted user's job) | Queue consumers, Event delivery and the report Workflow re-read the user's membership and role in D1 right before each consequential write; a lost right stops the work with a recorded reason (`NonRetryableError` in the Workflow) | `tests/queues.test.ts` (removed mid-run), `tests/authority.test.ts` (demoted, then removed) |
| Prompt injection in order or policy text | Untrusted text is wrapped in `<untrusted_data>` delimiters; SQL is fixed and parameterized; writes need annotations and confirmations | `tests/security.test.ts` |
| Secret leakage in logs or tool outputs | `redactSecrets` strips `token`, `secret`, `password`, `connectionString` and `database_url` keys before `auditLog` writes | `tests/security.test.ts` |

## Known gap: token audience

`validateTokenAudience` only compares an `X-Token-Audience` header the client itself sends, so it is not a real audience check. Access tokens here are opaque rows in D1 (`oauthAccessToken`), which has no audience or resource column, and steps 4 to 21 share one D1 database, so a token issued by one step's server is accepted by the others. The real fix is to issue audience-bound tokens (Better Auth's OAuth provider with `validAudiences`, verifying `aud === <origin>/mcp`) or give each server its own D1 database. Until then, this row is open.
