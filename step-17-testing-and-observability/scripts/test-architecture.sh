#!/usr/bin/env bash
# Tests the architecture check itself. For each rule it plants one mistake in a
# temporary copy of the source and expects the check to name that rule and file.
# Your own files are never changed. Run:  bash scripts/test-architecture.sh
set -uo pipefail
cd "$(dirname "$0")/.." || exit 2
check="$PWD/scripts/check-architecture.sh"
work=$(mktemp -d) || exit 2
trap 'rm -rf "$work"' EXIT
mkdir "$work/original" "$work/results"
cp -r src widgets "$work/original/" && rm -rf "$work/original/src/generated" || exit 2
n=0

# expect <exit code> <text the output must contain> <what this tests>
# Checks $copy. Cases run side by side; results are printed in order at the end.
expect() {
  local output status
  output=$(bash "$check" "$copy" 2>&1); status=$?
  if [ "$status" -eq "$1" ] && [[ "$output" == *"$2"* ]]; then echo "ok    $3"
  else echo "WRONG $3: expected exit $1 and \"$2\", got exit $status"; echo "$output" | sed 's/^/      /'; fi
}
fresh() {
  n=$((n + 1)); copy="$work/$n"; result="$work/results/$(printf %03d "$n")"
  cp -r "$work/original" "$copy" || exit 2
  while [ "$(jobs -rp | wc -l)" -ge 6 ]; do wait -n; done
}
# plant <rule> <file> <code> <what this tests>
plant() {
  fresh
  printf '\n%s\n' "$3" >> "$copy/$2"
  expect 1 "rule $1: $2:" "rule $1: $4" >"$result" &
}

fresh; expect 0 "passed" "the real code passes" >"$result" &

plant 1 src/draft-tools.ts 'import { Pool } from "pg";' "driver imported in a tool"
plant 1 src/sales.ts "const { neon } = await import('@neondatabase/serverless');" "driver loaded with import()"
plant 1 widgets/sales-chart.tsx 'import pg from "pg";' "driver imported in a widget"
plant 2 src/imports.ts "await tx.query(\"SELECT set_config('app.tenant_id', 'x', true)\");" "company set outside db.ts"
plant 2 src/tasks.ts 'await client.query("begin");' "transaction opened outside db.ts"
plant 2 src/index.ts 'const { HYPERDRIVE } = x;' "database address read outside db.ts"
plant 3 src/tasks.ts 'await env.SETTINGS.get(`org:${id}:report`);' "KV key built by hand"
plant 3 src/skills.ts 'await kv.put(orgId + ":playbook", "x");' "KV key joined by hand"
plant 3 src/tasks.ts $'await env.SETTINGS.put(\n  taskId,\n  "x");' "KV key by hand, on the next line"
plant 3 src/events.ts 'env.USER_STATE.idFromName(userId);' "object named without the company"
plant 4 src/imports.ts 'const k = env.CONFIRMATION_KEY;' "secret read directly"
plant 4 src/confirm.ts 'const k = env.CONFIRMATION_KEY;' "secret read past requireSecret"
plant 4 src/sales.ts 'const { AI } = env;' "env taken apart, which could hide a secret"
plant 5 src/sales.ts $'server.registerTool(\n"spy",\n{ inputSchema: z.strictObject({\n  orgId: recordId,\n}) });' "tool that takes a company"
plant 5 src/company-tools.ts $'server.registerTool(\n"spy",\n{ inputSchema: z.strictObject({\n  userId: recordId,\n}) });' "remove_member's exception used by another tool"
plant 6 src/sales.ts 'await env.AUTH_DB.prepare("x");' "sign-in database used by the sales code"
plant 7 src/skills.ts 'import { x } from "../tests/helpers.js";' "src importing tests"
plant 7 widgets/order-form.tsx 'import { x } from "../src/sales.js";' "widget importing server code"
plant 8 src/tenant.ts 'import { x } from "./sales.js";' "foundation importing upward"
plant 8 src/sales.ts 'import { x } from "./tasks.js";' "data layer importing a tool"
plant 8 src/retrieval.ts 'import { McpServer } from "@modelcontextprotocol/server";' "data layer importing the MCP SDK"
plant 8 src/tasks.ts 'import { x } from "./index.js";' "something importing index.ts"
plant 9 src/imports.ts 'console.log(rows);' "log written directly"
plant 10 src/tasks.ts 'const s = new McpServer({ name: "x" });' "second server without the guards"

# It must fail, not pass, when it can't look.
fresh; rm -r "$copy/widgets"; expect 2 "folder widgets/ is missing" "a missing folder" >"$result" &
fresh; rm "$copy"/widgets/*; expect 2 "has no source files" "an empty folder" >"$result" &
fresh; mv "$copy/src/db.ts" "$copy/src/database.ts"; expect 2 "src/db.ts, which doesn't exist" "a renamed file that a rule names" >"$result" &
fresh; copy="$work/nowhere"; expect 2 "no folder" "a missing step folder" >"$result" &
fresh; mkdir "$copy/bin"; printf '#!/bin/sh\nexit 2\n' > "$copy/bin/grep"; chmod +x "$copy/bin/grep"
PATH="$copy/bin:$PATH" expect 2 "search for rule 1 failed" "a search that fails" >"$result" &

wait
cat "$work"/results/*
passed=$(cat "$work"/results/* | grep -c '^ok ')
if [ "$passed" -ne "$n" ]; then echo "FAILED: $passed of $n cases behaved as expected."; exit 1; fi
echo "All good: $n of $n cases behaved as expected."
