# Architecture: the boundaries of this server

Coding agents write most of the changes here, and nobody reads every line. These rules keep the shape of the server safe anyway. Each one names the check that blocks a change that crosses it.

**Run it:** `npm run check:architecture`. It must pass before every commit.

**Who owns this file:** the server's owner, a person. An agent may propose a change to a rule. It never changes a rule, or `scripts/check-architecture.sh`, **in the same commit as the code the rule governs**, because then the rule would bend to fit the code.

## How a request flows

```text
AI client
  │  token
  ▼
src/index.ts          checks the token, finds the company, creates the server
  │                   with its limits, audit, logs and scopes
  ▼
Tools                 company, draft, imports, events, report-workflow, tasks,
  │                   confirm, skills (and the sales tools in index.ts)
  ▼
Data layer            sales, retrieval, embeddings, audit, authority, user-state
  │
  ▼
Foundation            db, tenant, secrets, scopes, access-token, validation, telemetry
  │
  ▼
Neon · D1 · KV · Durable Objects

Widgets run in the user's browser and reach the server only by calling tools.
Queues and the report Workflow start in their tool file, then use the same layers.
```

## The rules

1. **Only `src/db.ts` uses a Postgres driver.** Tools, resources and widgets never import one.
   Check: script, rule 1.
2. **Only `src/db.ts` opens a transaction, sets the company (`set_config`) or reads the database address.** Everything else calls `forTenant()`.
   Check: script, rule 2.
3. **Only `src/tenant.ts` builds KV keys and Durable Object names**, with `tenantKey()` and `tenantObjectName()`.
   Check: script, rule 3.
4. **Only `src/secrets.ts` reads a secret from `env`.** `src/auth.ts` may ask it for `BETTER_AUTH_SECRET`, and `src/confirm.ts` for `CONFIRMATION_KEY`. Nothing else asks for either.
   Check: script, rule 4.
5. **No tool takes a company or user ID as input.** Both come from the verified sign-in. One exception: `userId` in `remove_member`, which says who to remove, never who is asking.
   Check: script, rule 5, and `tests/unit/architecture.test.ts`, which reads the real tool list.
6. **Only the sign-in and membership files use `AUTH_DB`:** `access-token`, `auth`, `authority`, `company-tools`, `oauth-pages` and `tenant`.
   Check: script, rule 6.
7. **Folders stay apart.** `src/` imports nothing from outside `src/`. Widgets import only React and the MCP Apps React helpers.
   Check: script, rule 7.
8. **Layers import downwards only.** The foundation imports only itself. The data layer imports the foundation and itself, never a tool or the MCP SDK. Nothing imports `src/index.ts`.
   Check: script, rule 8.
9. **Only `src/telemetry.ts` writes logs or spans.** Everything else calls `logEvent()` and `withSpan()`.
   Check: script, rule 9.
10. **Only `src/index.ts` creates the MCP server**, so no tool can skip the limits, audit, logs and scopes.
    Check: script, rule 10.

## Why each rule was chosen

Claude proposed these from what the code already did on 2026-12-27, and the owner asked it to decide by best practice. The owner can overrule any of them.

| Question | Decision | Why, and what was turned down |
|---|---|---|
| Who opens a transaction and sets the company? | `src/db.ts` alone | One place to get row-level security right. `src/tenant.ts` decides who the company is; keeping the two apart means neither can quietly do both |
| Who builds keys and object names? | `src/tenant.ts` alone | A key without its company mixes companies' data. Files may still *use* KV; they can't make up a key |
| Who reads secrets? | `src/secrets.ts` alone, for two named files | It refuses a missing or weak secret. A direct read would skip that |
| Which folders import which? | `src` stays inside itself; widgets get React only | Test code can't reach production, and server code can't reach a browser |
| No `userId` in any tool? | Kept, with one named exception | An admin has to say who to remove. Renaming the field would pass the search and hide the same thing. The tool still checks the caller is an admin and that the person is in the caller's own company |
| Sales tools in `src/index.ts`? | Left as they are | They break no rule. Moving them to their own file would be tidier, as a separate change |

## What the check can't catch

The top of `scripts/check-architecture.sh` has the full list. The important ones:

- **It reads text, not meaning.** A name built at run time gets past it.
- **The wrong company passed to the right helper** looks fine to a search. The isolation tests catch that.
- **A query with no company filter** isn't searched for. Row-level security stops it, and `tests/integration/isolation.test.ts` proves it.
- **It can stop on a harmless comment** that names a forbidden thing. Reword the comment.

`npm run check:architecture:test` tests the check itself: it plants a mistake for every rule in a temporary copy and expects each one to be caught. Run it after any change to the check.

## When the check fails

1. Read the rule it names. Usually the code is wrong: use the module the rule points to.
2. If the rule is wrong, stop. Propose the rule change **by itself**, with the reason, and let the owner decide.
3. Only after that is agreed and committed, change the code.
