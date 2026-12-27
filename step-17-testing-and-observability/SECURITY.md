# Threat model: Stockroom MCP server (step 16)

**Scope:** the `learn-mcp-step-17-v2` Worker and the stores it uses. Its code was copied from step 16, where this review and the checks dated 2026-12-26 were done. **Reviewed:** 2026-12-26, before any hardening.
**Status:** every risk has a fix and a test, listed in the next section. The findings further down describe the server as first reviewed, and each "After prompt" note says what changed and what is left over.

How each finding was checked:

- **Tested:** reproduced locally in a throwaway copy, never against a live server.
- **Read:** found by reading the code or the installed library, not reproduced.

Sources: [MCP security best practices](https://modelcontextprotocol.io/docs/2026-07-28/tutorials/security/security_best_practices) and [authorization security considerations](https://modelcontextprotocol.io/specification/2026-07-28/basic/authorization/security-considerations).

## Each risk, its fix and its proof

Run the tests with `npm test`. Run `npm run db:rls-check` with the database owner's connection string to check the real database.

| Risk | Fix | Proved by |
|---|---|---|
| R1 Fake app, misleading consent | The consent page shows the name as unverified, the real address and the real permissions; registration is limited | `oauth-flow.test.ts`; `risks.test.ts` "R1" |
| R2 Weak tokens, no scopes | Signed tokens only, checked for issuer, audience, type and expiry; scopes per tool | `auth.test.ts` "401", "403" and "coverage" |
| R3 Public fallback secret | No fallback: a missing or weak secret stops sign-in and confirmations | `limits-audit.test.ts` "won't start sign-in" |
| R4 Self-service enterprise tier | Better Auth's company endpoints are closed | `injection.test.ts` "closes Better Auth's company endpoints" |
| R5 Missing or forged confirmations | A typed confirmation, sealed, single-use, 5 minutes, bound to company, user, tool and arguments | `confirm.test.ts` (every refusal, including replay from another company) |
| R6 Injected instructions | Records are marked and encoded as data; important writes need a person | `injection.test.ts` "an instruction hidden in someone else's text" |
| R7 Stale authority in background work | Membership and role are read again before each write | `background.test.ts` (removal and demotion mid-run) |
| R8 False zero reports | A failed query fails the step | `risks.test.ts` "R8" |
| R9 No rate limits | Limits per user, company and address | `limits-audit.test.ts` "rate limits" |
| R10 No audit log | An append-only `audit_log` | `limits-audit.test.ts` "audit log"; `db:rls-check` (the app can't edit or delete) |
| R11 Weak input checks, duplicate orders | Strict schemas; an order and its record are saved together | `injection.test.ts` "input rules"; `queues.test.ts` |
| R12 Raw errors | A reference number instead | `injection.test.ts` "hides internal errors" |
| R13 Shared database password | v2 has its own | Checked by hand on 2026-12-26: v2 refuses the old one |
| R14 Leaked invitation | Invitations are off | The R4 test: the same block covers every company endpoint |
| R15 Cross-tenant access | The company always comes from the token; row-level security on every table; private caching | `risks.test.ts` "R15"; `cross-tenant.test.ts`; `db:rls-check` on both databases |

## Assets

| Asset | Where it lives | What goes wrong |
|---|---|---|
| Business records: customers (with emails), orders, prices, revenue | Neon, shared and enterprise databases | One company sees or changes another's data; false orders |
| Accounts, memberships, roles, tier | D1 `AUTH_DB` | Account takeover, wrong role or tier |
| Access and refresh tokens, sign-in sessions, signing keys | D1 (opaque tokens are stored hashed) | Someone acts as the user |
| Secrets: `BETTER_AUTH_SECRET`, the `stockroom_app` password, the database owner's connection string | Worker secret, Hyperdrive, git-ignored local files | Forged sign-ins, direct database access |
| Instructions the model trusts: skills, policy passages, tool descriptions | KV, Neon, code | The model is steered into harmful calls |
| Reports, approvals, drafts, events, imports | KV, Workflows, Durable Objects, queues, Neon | False figures approved, lost or repeated work |
| Free-plan limits (Workers AI, queues, Workflows, D1) | Cloudflare and Neon accounts | The service stops for every company |

## Attackers

1. **Outsider with no account.** Can reach every public URL, and can sign up or register an OAuth client freely.
2. **Malicious or fake AI client.** Persuades a real user to approve it, or skips the confirmations it should show.
3. **Member of another company.** Has a valid token and tries other companies' IDs.
4. **Low-privilege, removed or demoted member.** Tries admin actions, or relies on work queued before the change.
5. **Rogue company admin.** Is trusted inside the company, but not to change its tier or attack other companies.
6. **Outsider who can only write text.** Puts instructions in a customer name, product name, CSV or document that the model reads later.
7. **Someone holding a leaked token or secret.**

The model itself is not an attacker, but it can be tricked. No tool may rely on it to behave.

## Entry points

| Entry point | Who can reach it | Main concern |
|---|---|---|
| `/api/auth/*`, `/sign-in`, `/consent` | Anyone | Open sign-up and client registration; also exposes Better Auth's own organization endpoints, which bypass our tools |
| `/.well-known/*`, `/health` | Anyone | Public by design |
| `/mcp` tools | Token holder | See the tool groups below |
| Resources (`ui://` widgets) | Token holder | Static HTML with no company data |
| Prompts | Nobody | None are registered |
| Skills (`monthly-sales-review`, `company-playbook`) | Token holder | The playbook contains text typed by an admin |
| Widgets | User, in the host's sandbox | Show database text; the order form calls `create_order` |
| Elicitation (`generate_sales_report`) | Client | The answer comes from the client, so it proves nothing by itself |
| Durable Object `UserState` | Tools and the events consumer | Named from the verified company and user |
| Queues (`order-imports-…`, `sales-events-…`, dead-letter queue) | Worker only | Work runs after the user's rights may have changed |
| Workflow and tasks | Tools | Can wait 7 days for approval |
| Database, KV and Cloudflare dashboards; the public Git fork | Operator | Secrets and shared passwords |

Tool groups:

- **Destructive:** `remove_member`, `cancel_task`, `clear_draft`, `add_policy_document` (replaces a document with the same title), `update_company_playbook` and `update_company_settings` (overwrite).
- **Business writes:** `create_order`, `submit_draft`, `bulk_import_orders`, `approve_report`.
- **Costly:** `search_sales_policy`, `find_products`, `add_policy_document` (Workers AI), and both report tools (Workflows).

## Top risks, ranked

Ranked by likelihood and impact together. **Critical** means fix before deploying.

| # | Risk | Level | Checked | Fix in |
|---|---|---|---|---|
| R1 | A fake client gets a user's full access through a misleading consent page | Critical | Registration tested, page read | Prompt 3 |
| R2 | Tokens have no tool permissions, and opaque tokens skip key checks | Critical | Read | Prompt 3 |
| R3 | The server runs with a public, hard-coded auth secret if the real one is missing | Critical | Read | Prompt 6 |
| R4 | A company admin can upgrade the company to the enterprise tier | High | Tested | Prompt 3 or 5 |
| R5 | Destructive tools run without a real confirmation | High | Tested | Prompt 4 |
| R6 | Stored text can instruct the model | High | Tested | Prompt 5 |
| R7 | Background work ignores demotions and checks membership too rarely | High | Read | Prompt 5 |
| R8 | A failed database query becomes a report showing zero sales | High | Read | Prompt 5 |
| R9 | Most tools and the sign-in endpoints have no effective rate limit | High | Read | Prompt 6 |
| R10 | There is no audit log | Medium | Read | Prompt 6 |
| R11 | Weak input checks let bad rows stall imports or duplicate orders | Medium | Partly tested | Prompt 5 |
| R12 | Raw internal errors reach the client | Medium | Tested | Prompt 5 or 6 |
| R13 | v2 and the live servers share a database password | Medium | Known from setup | Prompt 6 |
| R14 | Unverified emails can be used to accept a leaked company invitation | Low | Read | Prompt 3 |
| R15 | A cross-tenant leak through a missed check | Low now, severe if it happens | Read, existing tests | Prompt 7 |

### R1. Fake client and misleading consent

Anyone can register an OAuth client without signing in. A test registered one called "Claude" that sends users to `https://evil.example/cb`. The consent page then shows only "Your AI assistant" and part of a client ID. It never shows the redirect hostname, which the MCP specification requires. It also lists only profile permissions, not that the client can create orders or remove members. One click gives the attacker's client the user's access.

**Direction:** show the registered client name as unverified, the redirect hostname and the real permissions. Prefer Client ID Metadata Documents and limit open registration.

**After prompt 3:** the consent page shows the name as unverified, the redirect host and the real permissions (`tests/oauth-flow.test.ts`). Registration is limited per address since prompt 6. Left over: a user can still approve a fake app, so the page's wording is the main defence.

### R2. Weak token checks and no scopes

JWTs are checked for signature, issuer, audience and expiry. Opaque tokens (`src/access-token.ts`) are checked only for existence, a user and expiry: the code ignores which resource they were issued for, whether they were **revoked**, and their scopes. An opaque token with no expiry date never expires.

The only scopes are `openid`, `profile`, `email` and `offline_access`, so every token can call every tool its user's role allows. A JWT also carries no company, so a user in several companies always gets the oldest membership, not one they chose.

**Direction:** check audience, revocation and expiry for both kinds, or refuse opaque tokens. Add read, write and admin scopes per tool, and bind the company to the token.

**After prompt 3:** done, and tested in `tests/auth.test.ts`. Opaque tokens are refused. Left over: a signed token can't be revoked, so it works until it expires (15 minutes at most), although a removed member is still refused at once. A user in several companies is connected to the oldest one, because there is no company picker yet.

### R3. Public fallback secret

`src/auth.ts:14` uses a fixed string when `BETTER_AUTH_SECRET` is missing or empty. That string is in a public repository, so anyone could forge signed sign-in data on a server that uses it.

**Direction:** refuse to start without a strong secret.

**After prompt 6:** `src/secrets.ts` stops with an error if a secret is missing, short or still the example text. Tested in `tests/limits-audit.test.ts`.

### R4. Self-service enterprise tier

The tier is read from the organization's `metadata`, and Better Auth's public `/api/auth/organization/update` endpoint lets a company admin edit that field. In a test, a new account set `tier: "enterprise"` on its own company, and the server then resolved it as enterprise. That sends its queries to the enterprise database. Row-level security still applies there, but the customer gets a paid tier for free and enters a database meant for others.

**Direction:** keep the tier where customers can't write, and block or restrict the organization endpoints we don't use.

**After prompt 5:** every `/api/auth/organization/*` endpoint answers 404 (`src/auth.ts`, tested in `tests/injection.test.ts`). An operator sets the tier in the database.

### R5. Missing and forgeable confirmations

- `remove_member`, `cancel_task`, `clear_draft` and the overwriting tools ask for nothing.
- `remove_member` lets an admin remove an owner or the last admin. In a test, the only admin removed themselves, leaving the company with nobody in charge.
- `cancel_task` lets any member cancel a colleague's report.
- `generate_sales_report` asks for confirmation but has no `requestState`. In a test, a first call that already contained `confirm: true` was accepted, although the server had never asked.
- `add_policy_document`, `update_company_playbook` and `update_company_settings` overwrite data but say `destructiveHint: false`.

**Direction:** sealed `requestState` bound to company, user, tool, arguments and expiry, plus a two-call fallback. Protect owners and the last admin.

**After prompt 4:** done, and tested in `tests/confirm.test.ts`. Every confirmation lasts 5 minutes, works once, and is bound to the company, user, tool and arguments (`confirmationBinding` in `src/confirm.ts`). Only an owner can remove an owner, the last admin can't be removed, and only the requester or an admin can cancel a report.

Left over:

- In the two-call fallback, the server can't tell whether the person or the model typed the word. The host's own approval prompt is the second line of defence.
- A client that supports forms could still answer one itself. Confirmations protect against mistakes and a tricked model, not against a malicious client that the user approved (R1).
- `add_to_draft`, `subscribe_events` and starting a report don't ask. They only affect the user, or need an admin's approval later.

### R6. Prompt injection through stored text

Customer and product names, policy passages, import errors and company names reach the model as ordinary text. The playbook skill wraps its values in `<company_data>`, but doesn't escape them. In a test, a payment term containing `</company_data>` closed the wrapper, and the text after it appeared as part of the skill. Skills are the worst place for this, because the model treats them as instructions.

Widgets are safer: React escapes the text, and none of them inserts raw HTML.

**Direction:** escape or encode stored values, limit them to one line, and label them as untrusted. Rely on scopes, roles and confirmations to stop writes, not on the label.

**After prompt 5:** tool results wrap records in `<untrusted_data>` as encoded JSON that can't close the tag, and the playbook skill does the same. The server's instructions tell the model to treat records as data. CSV cells must match strict formats and are never repeated in errors. `tests/injection.test.ts` plays a fully tricked model that calls every important write tool as an admin, and nothing is written.

Left over: in the two-call fallback for older clients, a tricked model could supply the confirmation word itself. There, only the host's approval prompt stops it.

### R7. Authority at run time

`verifyUserStillAuthorized` reads the user's role but never uses it, so a demotion has no effect. Imports check membership once per message of up to 10 rows, not before each order. The Workflow checks membership before reading sales, and correctly re-checks the approver's role before publishing.

**Direction:** pass the required role to the check, and run it right before each write.

**After prompt 5:** `checkAuthority` (`src/authority.ts`) runs before every imported order, before each Workflow step that reads or saves, and before each event is delivered. It uses the current role and tier. The one job with nobody behind it, `service:import-cleanup`, can only mark import rows as failed. Its limit is in code: it still uses the shared `stockroom_app` database role. Tested in `tests/background.test.ts`.

### R8. False zero reports

If the sales query fails for any reason, `src/report-workflow.ts` catches the error and returns 0 orders and 0 revenue. An admin could then approve and publish it as real. The fallback exists only to help unit tests.

**Direction:** let the step fail and retry, and give tests a stub database instead.

**After prompt 5:** done. A failed query now fails the step, which retries.

### R9. No effective rate limits

Only `add_to_draft` and `submit_draft` are limited. Imports, orders, searches, document indexing and reports are not. Better Auth's own limiter keeps its counts in memory by default, and Workers don't share memory between instances, so password guessing and mass client registration are barely limited.

**Direction:** per-user limits in the Durable Object, a company-wide limit on costly tools, and stored limits for sign-in, sign-up and registration.

**After prompt 6:** done, and tested in `tests/limits-audit.test.ts`.

| What | Limit |
|---|---|
| Tools that read | 120 a minute per user |
| Tools that write | 30 a minute per user (a confirmed action uses 2) |
| Costly tools (search, imports, policies, reports) | 20 a minute per user, 500 a day per company |
| Sign-in | 10 a minute per address |
| Sign-up | 10 an hour per address |
| App registration | 30 an hour per address |

Left over: requests that call no tool, such as reading a skill, aren't limited. An attacker with many addresses can still guess slowly.

### R10. No audit log

Nothing records who called which tool, when, or with what result. After an incident we couldn't say who removed a member or approved a report.

**Direction:** log user, company, tool, time and result, with no secrets or full personal data.

**After prompt 6:** every tool call that runs writes a row to `audit_log` in the company's own database, and a log line: company, user ID, app, tool, the ID acted on, result, time and duration. No names, emails, arguments or results are stored. The app can add and read rows but can't change or delete them, checked against the real v2 databases. Refused tokens, missing scopes and rate-limited calls are log lines only, so a flood of them can't fill the database.

Left over: if the database is down, the row is lost but the log line remains. Rows are kept until the database owner deletes them, so decide how long you need them.

### R11. Input checks and repeated work

- The CSV parser accepted the date `2026-99-99` and a quantity of 99,999,999,999 in a test. It also has no limit on ID length or row count beyond 50,000 characters.
- An unknown product makes the import throw instead of recording a failed row, so the message is retried, then moved to a dead-letter queue nobody reads. The import stays unfinished.
- The order and its "row done" record are saved in separate transactions. A crash between them creates a duplicate order on retry.
- Two `submit_draft` calls at once can create two orders.
- `allowOrderCreation: false` is saved and shown, but no tool enforces it.

**After prompt 5:** all fixed. Shared rules are in `src/validation.ts` and are checked again on queue messages. An imported order and its "done" record are saved together, a draft can be submitted only once, and the setting is enforced everywhere, including mid-import.

### R12. Raw errors

A failed database connection returned its internal message, `connection attempt failed`, to the client. Other database errors could reveal table or constraint names.

**Direction:** log the detail with a request ID and return a plain message.

**After prompt 5:** done in `src/structured-text.ts`.

### R13. Shared database password

The v2 Neon branch was copied from the branch the live servers use, so it has the same `stockroom_app` password and a copy of their data. A leak in one exposes both.

**Direction:** give the v2 branch its own password, and document how to rotate each secret.

**After prompt 6:** done on 2026-12-26. The old password no longer opens the v2 branch, and the live servers' password is unchanged. The owner role wasn't changed. It is used only for migrations and isn't stored in the project.

### R14. Unverified email

Anyone can sign up with an email address they don't own, because it is never verified. An attacker who also gets hold of an invitation's ID, which can't be guessed, could join the company as the invited person.

**Direction:** require a verified email for invitations, or turn invitations off until email sending exists.

**After prompt 5:** invitations are off, because the organization endpoints are closed.

### R15. Cross-tenant access

This is the most damaging failure, but today's defences are layered and sound. The remaining gap is proof: `db/rls-check.ts` covers only 5 of the 10 business tables. It skips `policy_documents`, `policy_passages`, `imports`, `import_rows` and `sales_reports`.

**After prompt 7:** it now covers every table with a company column, and fails if a new one has no protection. It passed on both v2 databases on 2026-12-26.

## What already works

- The company, role and tier are resolved on the server for every request, and no tool accepts a company ID.
- Membership is checked on every call, so a removed member loses access immediately.
- Row-level security is forced on every business table, fails closed, and the app's role can't bypass it. Queries use parameters.
- KV keys and Durable Object names start with the verified company.
- Holding a task, report or import ID isn't enough: each lookup is limited to the caller's company.
- User tokens are never passed to another service.
- Sign-in and consent pages can't be framed or cached.
- Skill results are marked private, so shared caches don't store them.

## Secrets and how to rotate them

Rotate a secret at once if it may have leaked, and otherwise about every 90 days. Type new values only in your own terminal or a dashboard. Never put them in chat, code or Git. To make a random value:

```bash
node -e "console.log(require('crypto').randomBytes(32).toString('base64url'))"
```

| Secret | Protects | How to rotate | What users notice |
|---|---|---|---|
| `BETTER_AUTH_SECRET` | Sign-in cookies and the stored signing key | 1. `npx cf workers secrets update BETTER_AUTH_SECRET`. 2. Straight after, run `DELETE FROM jwks` in the v2 D1 database, because the old signing key can't be read with the new secret. A new key is made on the next sign-in. | Apps renew their access; some people sign in again |
| `CONFIRMATION_KEY` | Confirmations | `npx cf workers secrets update CONFIRMATION_KEY` | Confirmations waiting at that moment must be started again |
| Token signing key (`jwks` table) | Access tokens | Automatic every 90 days. If it leaks, run `DELETE FROM jwks`. | Apps renew their access |
| `stockroom_app` password | Business data | 1. In Neon, choose the **step-17-v2** branch and reset the role's password. 2. Edit both `learn-mcp-step-17-v2` Hyperdrive configs with the new one, keeping caching off. 3. Update `.dev.vars`. | Errors between steps 1 and 2, so do them together |
| Database owner password | Everything in the database | Reset `neondb_owner` on the same branch in Neon. Nothing stores it. | Nothing |
| `cf`, Wrangler and Neon sign-ins on your computer | Your accounts | Sign out and in again, and remove old sessions in each dashboard | Nothing |

Always check the branch name in Neon first: resetting a password on `production` breaks the live servers.

The rotation of `BETTER_AUTH_SECRET` is tested in `tests/limits-audit.test.ts`, and the `stockroom_app` one was done for real on the v2 branch.

**Where secrets were looked for (2026-12-26):** all tracked files, the whole Git history, the built widgets, logs, errors and tool results. None were found.

## Fixed before the first deploy

**Sign-in didn't work with the copied migration.** `migrations/0001_better_auth.sql` is older than the installed Better Auth 1.7.29. It lacks 3 tables, including `oauthResource`, and many columns, so sign-up and client registration both failed in a test. The live database was updated without a migration file being saved. The new v2 database needs a second migration, plus an `oauthResource` row for its own `/mcp` address. The tests didn't notice because they insert tokens directly and never sign in.

**After prompt 3:** `migrations/0002_better_auth_1_7.sql` fixes this, and a test now signs in for real. The server registers its own `/mcp` address. The migration was applied to the remote v2 database before the first deploy.

## Out of scope

- Security of Claude, ChatGPT, Cloudflare and Neon themselves.
- Risks for local (stdio) servers and MCP proxies: this server is neither.
- Payments, which arrive in step 20.
