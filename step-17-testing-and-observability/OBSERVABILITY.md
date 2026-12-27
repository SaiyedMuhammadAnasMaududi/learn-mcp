# Observability: where to look when something breaks

**Start here:** find the call in the **logs**, open its **trace** to see which part was slow or failed, then check the **audit log** if the question is "who did this?".

| Question | Look in |
|---|---|
| What happened to this call, and why did it fail? | Workers Logs, `event = tool_call` |
| Which part was slow? | The trace: sign-in, database, queue, Workflow or Workers AI |
| Is it one user or everyone? | Workers Logs, counted by `orgId` or `tool` |
| Who changed this, last month? | `audit_log` in the company's own database |
| Is the whole Worker failing? | **Metrics** in the Cloudflare dashboard: requests, errors, CPU time |

In the dashboard, open **Workers & Pages**, choose the Worker, then **Observability**. New logs take 15 to 60 seconds to appear. Logs and traces are kept for **7 days**; `audit_log` rows are kept until someone deletes them.

## When a user reports a problem

1. **They have a reference number** ("Quote reference 1a2b…"): search the logs for it. The `tool_error` line gives the tool and the kind of error. Open the trace from that line.
2. **They don't:** ask for the time and what they were doing. Filter `tool_call` by their `userId` and look at `errorType`.
3. **There's no `tool_call` line at all:** the request never reached a tool. Look for `auth_refused` at that time. If that's missing too, the client never called us.

## What `errorType` means

| `errorType` | Meaning | What to do |
|---|---|---|
| `internal` | Our fault: the database, a binding or a bug | Find the `tool_error` line with the same time and open its trace |
| `invalid_arguments` | The model sent arguments our schema refuses. `fields` names them | If it's common, the tool's description or schema is unclear: fix it and rerun the evals |
| `forbidden` | The user's role doesn't allow it | Expected. Many in a row for one user is worth a look |
| `insufficient_scope` | The app hasn't been given that permission | The client should ask the user for it. If it doesn't, they reconnect |
| `rate_limited` | Over a limit in `src/guard.ts` | Look for a loop: the same tool, over and over |
| `not_found` | No such ID **in this company** | Usually a typo. It looks the same when another company owns the ID, on purpose |
| `not_confirmed` | A confirmation was missing, wrong, expired or already used | Expected now and then. Often: someone took over 5 minutes, or a replay was stopped |
| `rejected` | A business rule said no, such as an empty draft | Read the rule in that tool's code |

`result` is `ok`, `asked` (it stopped to ask for a confirmation), `denied` or `error`.

## Every log line we write

Each is one line of JSON from `src/telemetry.ts`.

| `event` | When | Level |
|---|---|---|
| `tool_call` | Every call to one of our tools, even one that was refused before it ran | log, or error if `internal` |
| `tool_error` | An unexpected error, with the reference the user saw | error |
| `auth_refused` | A 401 or 403 before any tool | warn |
| `auth` | A message from Better Auth, with emails removed | log |
| `import_batch`, `import_batch_failed` | Up to 10 import rows were processed, or failed and will be retried | log, error |
| `import_gave_up` | Rows failed on every try and were marked as failed | error |
| `import_message_invalid` | A malformed queue message was dropped | error |
| `event_delivery`, `event_delivery_failed` | An event reached a user's list, or will be retried | log, error |
| `event_not_queued` | An order was saved but its event wasn't sent | error |
| `report_step`, `report_step_failed` | A step of the sales report ended, or failed | log, error |
| `audit_write_failed` | The call worked but its audit row wasn't saved | error |
| `db_idle_connection_lost` | A spare database connection dropped. The next query opens a new one. Normal about 10 seconds after a report's steps | warn |

**Following work into the background:** a tool call's `requestId` is copied into its queue messages and Workflow. Search for that one `requestId` to see the call, each import batch and each report step together. (Cloudflare's own `$metadata.requestId` is different: it covers one Worker run only.)

**A report's lines arrive late.** Cloudflare stores a Workflow's log lines only when the run ends or wakes up, so a report waiting for approval has no `report_step` lines in the stored logs yet. Use its trace, the live tail, or `npx cf workflows instances get <reportId> --workflow-name generate-sales-report-step-17-v2`, which lists every step and its result.

## Reading a trace

Cloudflare adds spans for KV, D1, Durable Objects and requests by itself. Ours are:

| Span | Covers |
|---|---|
| `tool <name>` | The whole tool, with `tool.result` and `error.type` |
| `db.transaction` > `db.connect`, `db.query` | One company's transaction. `db.query.summary` says which, such as `INSERT orders` |
| `queue.send`, `queue.process` | Putting a message on a queue, and handling one |
| `workflow.create`, `.status`, `.send_event`, `.terminate` | Controlling a report |
| `workflow.step` | The work inside one step of the report |
| `ai.embed` | Workers AI turning text into a search vector |

What to look for:

- **A long `db.connect`:** Neon was asleep (it stops after 5 idle minutes on the free plan). The next call should be quick.
- **Many short `db.query` spans in a row:** the time goes on trips to the database, not the SQL. Combine the queries.
- **`queue.process` starting late:** normal. Queues wait a few seconds to fill a batch.
- **0 ms spans:** the clock only moves when the Worker waits for something, so pure computing shows as 0.

## Common problems

| Symptom | Check first |
|---|---|
| Every tool returns "Something went wrong" | `tool_error` lines. A Postgres code starting `28` means a wrong password; `53` means the Neon project is over its limits |
| Nobody can sign in | `auth` lines. If `BETTER_AUTH_SECRET` is missing or weak, sign-in stops on purpose |
| An import stays on "queued" | `import_batch` for its `importId`. If there is none, look at the queue in the dashboard; if it repeats as `import_batch_failed`, use its `errorType` |
| A report never becomes ready | The Workflow's own steps (command above). `report_step_failed` may not be stored until the run ends |
| "Not ready to approve" right after starting a report | Normal for up to a minute, because KV can be a minute behind |
| An order has no event | `event_not_queued`, then `event_delivery` with its `requestId`. Bulk imports never send events |
| The model stopped using a tool | Count `tool_call` by `tool` over time, then rerun the evals. Logs can't show a tool that was never chosen |

## Commands

Ask Claude to run these. They only read.

Watch live, failures only:

```bash
npx cf observability tail --worker learn-mcp-step-17-v2 \
  --filters '{"filterCombination":"and","filters":[{"key":"errorType","type":"string","operation":"exists"}]}'
```

How many calls, and how they ended, per tool for the last 24 hours (Git Bash):

```bash
NOW=$(date +%s000)
npx cf o11y telemetry query --query-id adhoc --preview \
  --timeframe-from $((NOW - 86400000)) --timeframe-to $NOW \
  --view calculations --ignore-series --parameters-limit 100 \
  --parameters-filters '[{"key":"$metadata.service","type":"string","operation":"eq","value":"learn-mcp-step-17-v2"},{"key":"event","type":"string","operation":"eq","value":"tool_call"}]' \
  --parameters-calculations '[{"operator":"count"}]' \
  --parameters-group-bys '[{"type":"string","value":"tool"},{"type":"string","value":"result"}]'
```

For speed, add `{"operator":"p95","key":"durationMs","keyType":"number"}` to the calculations: 95% of calls were faster than that number. Don't count failures that way, because calls refused before they ran have no `durationMs` and disappear from the table. Without `--parameters-limit`, only 10 rows come back.

To see single lines, use `--view events --limit 20` and leave out the calculations and group-bys. Keep a filter on `event` (`"operation":"exists"` for all of them), or trace spans fill the list. To follow one request, filter on `requestId`.

To see one trace, take `$metadata.traceId` from a log line and filter on that key instead, with `--view events --limit 200`. Each span has a `name`, `startTime`, `durationMS` and `parentSpanId`.

The live tail can take up to 30 seconds to connect. Wait for "Connected" before you make the call you want to see.

Who did what in one company (the database hides every other company):

```sql
BEGIN;
SELECT set_config('app.tenant_id', '<org id>', true);
SELECT at, actor, tool, target, result FROM audit_log ORDER BY at DESC LIMIT 50;
COMMIT;
```

## What is never logged

No arguments, results, names, emails, SQL values, tokens, passwords or error messages. We log IDs, counts, times and kinds of failure. To look up a person, take the user ID to the sign-in database.

- **URLs lose their query string** (`redactQueryString`), because OAuth puts one-time codes there.
- **Invocation logs are off**, because they copy the details of each request.
- **Cloudflare's automatic spans** still record some details of each request, such as the client's app name and rough location. For Claude and ChatGPT that's usually their servers, but on the sign-in pages it's the user's own browser.

`tests/unit/telemetry.test.ts` checks that arguments, results and error messages stay out of our lines. When you add a log line, use `logEvent`, and never pass it a whole object from a user or the database.

## Limits

- **Free plan:** 0.5 GB of logs and traces a day for the whole account. After that nothing more is stored until 00:00 UTC, but the Worker keeps running. If you get close, lower `headSamplingRate` for traces first, then logs.
- **Nothing alerts you.** Someone has to look. An alert on `errorType = internal` is the first one worth adding.
- **A call to a tool that doesn't exist** leaves no `tool_call` line, because the MCP SDK refuses it first.
- **`audit_log` has only calls that ran.** Refused and rate-limited ones are in the logs, so a flood of them can't fill the database.
