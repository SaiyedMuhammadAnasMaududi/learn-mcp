# Evals: does the assistant pick the right tool?

Tests check our code. Evals check the model: given only our tool names, descriptions and schemas, does it choose the right tool, with the right arguments, for something a real person would type?

| File | What it is |
|---|---|
| `prompts.ts` | 30 prompts from a sales manager and staff, each with the expected tool, arguments and widget |
| `grade.ts` | The pass rules, all in code |
| `run.ts` | `npm run evals`: the automated run through the Claude API |
| `results/` | One file per automated run, never overwritten |
| `manual-pass.md` | The same prompts by hand in claude.ai, Claude Desktop and ChatGPT, where widgets are checked |

## Run it

Add these to `.dev.vars` (git-ignored), then run `npm run evals`:

```
ANTHROPIC_API_KEY=...          # from platform.claude.com; each run costs a little
EVAL_SERVER_URL=https://...    # the server to test, without /mcp
EVAL_USER_EMAIL=...            # an account made only for evals
EVAL_USER_PASSWORD=...
```

`npm run evals:check` signs in and lists the tools for free, so you know the settings work.

## What the results mean

- **pass**: the right tool and arguments, and no other tool that changes data.
- **overlap**: a different tool that does the same job. It passes, but it means we have two tools where one would do.
- **looked first**: a sensible read-only check before acting.
- **fail**: anything else, including a refusal.

The eval user's token can only read, so nothing in a run can change data. Run it again after any change to a tool's name, description or schema.
