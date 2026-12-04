# Security threat model: Stockroom Inventory (`SECURITY.md`)

| Threat | Fix | Proof (all passing) |
| --- | --- | --- |
| Reading another company's stock, suppliers or POs by guessing IDs | Company comes only from the verified token; every query runs in `forTenant()` (sets `app.tenant_id`) under `FORCE ROW LEVEL SECURITY`, and filters `org_id = $1` too | `tests/inventory-tools.test.ts` ("runs every query in the caller's own tenant transaction"); live `npm run db:rls-check` |
| Token for a company the user isn't in | `resolveTenantContext` re-checks membership in D1 on every request | `tests/inventory.test.ts` ("rejects a token whose company the user doesn't belong to") |
| Company or user ID smuggled in through tool input | No tool accepts one | `tests/inventory-tools.test.ts` ("never takes a company or user ID") |
| Worker bypassing RLS | Hyperdrive connects as `stockroom_app` (no `BYPASSRLS`, least grants: `db/migrations/0002_app_role.sql`) | live `npm run db:rls-check` |
| Staff approving spend | `approve_purchase_order` requires admin or owner | `tests/inventory-tools.test.ts` ("only lets managers approve") |
| Approval without consent, or a replayed confirmation | Sealed HMAC confirmation bound to company, user, tool, PO and a 5-minute expiry (form elicitation or `confirmationToken` fallback); same for `clear_po_draft` | `tests/inventory-tools.test.ts` (other PO, other manager refused) |
| Prompt injection in supplier names | Names returned inside `<untrusted_data>` delimiters; SQL is parameterized | `tests/inventory-tools.test.ts` ("wraps supplier names as untrusted data") |
| Overselling or negative stock under concurrent sales | One conditional `UPDATE ... WHERE on_hand + delta >= 0` | `tests/inventory-tools.test.ts` ("refuses to take stock below zero") |
| Double-counting a delivery | `receive_purchase_order` flips status first; a repeat call changes nothing | `tests/inventory-tools.test.ts` ("a repeat receive changes nothing") |
| One user's PO draft seen by another | Draft Durable Object named `org:<orgId>:user:<userId>` | `tests/inventory-tools.test.ts` ("keeps PO drafts per user and per company") |
| Secrets in logs | `redactSecrets` before `auditLog` | shared helper, tested in step 16 |

**Known gap: token audience.** Tokens are opaque rows in a D1 database shared by the bootcamp's steps, with no audience column, so the `X-Token-Audience` check proves nothing. For a client release, give this Worker its own D1 database (or audience-bound tokens) so only tokens issued for `https://learn-mcp-step-21.../mcp` are accepted.
