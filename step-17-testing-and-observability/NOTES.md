Not deployed yet. After the deploy, replace this line with the live `/mcp` URL.

# Step 17: testing, evals and observability

- Tests: `npm test`. The integration tests use their own Neon branch (`.dev.vars.tests.example`).
- Evals: [evals/README.md](evals/README.md)
- Logs and traces: [OBSERVABILITY.md](OBSERVABILITY.md)
- Boundaries: [ARCHITECTURE.md](ARCHITECTURE.md)

## Proof that the architecture check works

On 2026-12-27, `import { Pool } from "pg";` was added to the first line of `src/draft-tools.ts` on purpose, and the check was run. The edit was then undone and never committed. The check printed:

```text
rule 1: src/draft-tools.ts:1:import { Pool } from "pg";
        ^ Only src/db.ts may use a Postgres driver.

FAILED. Read ARCHITECTURE.md. Fix the code, or propose a rule change on its own.
exit 1
```

The typecheck passed with the same edit in place, so it would not have stopped this change.
