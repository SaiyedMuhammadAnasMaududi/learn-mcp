#!/usr/bin/env bash
# Checks the rules in ARCHITECTURE.md by searching the source. Run it from the
# step folder:  bash scripts/check-architecture.sh
#
#   exit 0  every rule holds
#   exit 1  a rule is broken: prints the rule, the file, the line and the code
#   exit 2  it could not check: a folder or file is missing, or a search failed.
#           That is a failure too. A check that didn't run must never look green.
#
# WHAT IT CANNOT CATCH. It reads text; it doesn't run or understand the code.
#   - Names built at run time: import("p" + "g"), env[someVariable] inside
#     secrets.ts, or a KV key put together elsewhere and passed in as `key`.
#   - A wrong value handed to the right helper: tenantKey(someoneElsesOrgId).
#     The cross-tenant tests check that.
#   - A tool input hidden behind a variable, such as inputSchema: sharedSchema.
#     tests/unit/architecture.test.ts reads the server's real tool list instead.
#   - A query that forgets its company filter. Row-level security stops that,
#     and tests/integration/isolation.test.ts proves it.
#   - A package that opens its own connections, or code in src/generated.
#   - Whether a rule is any good. That is a person's job.
# It may also stop on a comment or a string that names a forbidden thing. Reword it.
#
# Never change this file, or a rule, in the same commit as the code it governs.
set -uo pipefail
export LC_ALL=C

cannot_check() { echo "CANNOT CHECK: $1" >&2; exit 2; }

cd "${1:-.}" || cannot_check "no folder ${1:-.}"
for folder in src widgets; do [ -d "$folder" ] || cannot_check "folder $folder/ is missing"; done

list_files() {
  local found
  found=$(find "$1" -type f \( -name '*.ts' -o -name '*.tsx' -o -name '*.mts' -o -name '*.js' -o -name '*.jsx' -o -name '*.mjs' \) \
    -not -path 'src/generated/*' | sort) || cannot_check "could not list $1/"
  [ -n "$found" ] || cannot_check "$1/ has no source files"
  printf '%s\n' "$found"
}
src_list=$(list_files src) || exit 2
widget_list=$(list_files widgets) || exit 2
mapfile -t SRC <<<"$src_list"
mapfile -t WIDGETS <<<"$widget_list"

broken=0
# report <rule> <why> <hits, one "file:line: code" per line>
report() {
  [ -n "$3" ] || return 0
  while IFS= read -r hit; do echo "rule $1: ${hit%$'\r'}"; done <<<"$3"
  echo "        ^ $2"
  broken=$((broken + 1))
}

# only_in <rule> <why> "<allowed files>" <pattern> <files...>
# The pattern may appear in the allowed files and nowhere else.
only_in() {
  local rule=$1 why=$2 allowed=$3 pattern=$4 hits status file kept=""
  shift 4
  for file in $allowed; do
    # If an allowed file was renamed, the rule no longer describes the code.
    [ -f "$file" ] || cannot_check "rule $rule allows $file, which doesn't exist"
  done
  hits=$(grep -nHE -- "$pattern" "$@")
  status=$?
  [ "$status" -le 1 ] || cannot_check "the search for rule $rule failed"
  while IFS= read -r hit; do
    [ -n "$hit" ] || continue
    case " $allowed " in *" ${hit%%:*} "*) ;; *) kept+="$hit"$'\n' ;; esac
  done <<<"$hits"
  report "$rule" "$why" "${kept%$'\n'}"
}

# --- 1. The Postgres driver ---------------------------------------------------
only_in 1 "Only src/db.ts may use a Postgres driver." "src/db.ts" \
  "[\"'\`](pg|pg-[a-z-]+|postgres|@neondatabase/[a-z-]+)(/[^\"'\`]*)?[\"'\`]" "${SRC[@]}" "${WIDGETS[@]}"

# --- 2. Transactions and the company they run for -----------------------------
only_in 2 "Only src/db.ts may open a transaction, set the company or read the database address. Use forTenant()." "src/db.ts" \
  "set_config|app\.tenant_id|\b(BEGIN|COMMIT|ROLLBACK|SAVEPOINT|START TRANSACTION)\b|[\"'\`] *([Bb]egin|[Cc]ommit|[Rr]ollback)\b|\b[Ss][Ee][Tt] +([Ll][Oo][Cc][Aa][Ll]|[Ss][Ee][Ss][Ss][Ii][Oo][Nn]|[Rr][Oo][Ll][Ee])\b|runInTenantTransaction|createHyperdriveExecutor|HYPERDRIVE|connectionString" "${SRC[@]}"

# --- 3. KV keys and Durable Object names --------------------------------------
why3="KV keys and Durable Object names come only from tenantKey() and tenantObjectName() in src/tenant.ts."
only_in 3 "$why3" "src/tenant.ts" "[\"'\`]org:|idFromString|newUniqueId" "${SRC[@]}"
# Each KV call and object lookup must be given a helper's result: the helper
# itself, or a variable called key or name. The argument may be on the next line.
hits=$(awk '
  function judge(rest) {
    sub(/^[ \t]+/, "", rest)
    if (rest !~ /^(tenantKey\(|tenantObjectName\(|key[,)]|name[,)])/) print where ": " code
  }
  { sub(/\r$/, "") }
  waiting { waiting = 0; judge($0) }
  match($0, /((SETTINGS|kv)\.(get|put|delete|list|getWithMetadata)(<[^(]*>)?|idFromName|getByName)\(/) {
    where = FILENAME ":" FNR; code = $0; rest = substr($0, RSTART + RLENGTH)
    if (rest ~ /^[ \t]*$/) waiting = 1; else judge(rest)
  }' "${SRC[@]}") || cannot_check "the search for rule 3 failed"
report 3 "$why3" "$hits"

# --- 4. Secrets ---------------------------------------------------------------
why4="Only src/secrets.ts reads a secret from env. src/auth.ts and src/confirm.ts each ask it for their own."
only_in 4 "$why4" "src/secrets.ts" "env\.(BETTER_AUTH_SECRET|CONFIRMATION_KEY)|\benv\[|\} *= *(this\.)?env\b|process\.env" "${SRC[@]}"
only_in 4 "$why4" "src/secrets.ts src/auth.ts" "BETTER_AUTH_SECRET" "${SRC[@]}"
only_in 4 "$why4" "src/secrets.ts src/confirm.ts" "CONFIRMATION_KEY" "${SRC[@]}"

# --- 5. Tool inputs -----------------------------------------------------------
# Looks only inside inputSchema: ( ... ), so results and queue messages are free
# to carry IDs. The one exception is the person remove_member removes.
hits=$(awk '
  { sub(/\r$/, "") }
  /registerTool\(|registerAppTool\(/ { tool = "" }
  tool == "" && match($0, /^[ \t]*"[a-z_]+",$/) { tool = $0; gsub(/[ \t",]/, "", tool) }
  /inputSchema:/ { inside = 1; depth = 0 }
  inside {
    if ($0 ~ /(^|[^A-Za-z_])(orgId|org_id|organizationId|companyId|company_id|tenantId|tenant_id|userId|user_id|memberId|member_id|actorId)["]?[ \t]*:/ &&
        !(FILENAME == "src/company-tools.ts" && tool == "remove_member" && $0 ~ /^[ \t]*userId: recordId,$/))
      print FILENAME ":" FNR ": " $0
    text = $0
    depth += gsub(/\(/, "", text) - gsub(/\)/, "", text)
    if (depth <= 0) inside = 0
  }' "${SRC[@]}") || cannot_check "the search for rule 5 failed"
report 5 "No tool takes a company or user ID as input. Both come from the verified sign-in." "$hits"

# --- 6. The sign-in database --------------------------------------------------
only_in 6 "Only the sign-in and membership files may use AUTH_DB." \
  "src/access-token.ts src/auth.ts src/authority.ts src/company-tools.ts src/oauth-pages.ts src/tenant.ts" \
  "AUTH_DB" "${SRC[@]}"

# --- Imports, for rules 7 and 8 -----------------------------------------------
# One line per import: file, line, "own" or "package", target. Our own files are
# resolved to a path, so ./db.js in src/sales.ts becomes src/db.
imports=$(awk '
  function resolve(from, spec,   parts, out, n, i, top) {
    sub(/[^\/]*$/, "", from)
    n = split(from spec, parts, "/"); top = 0
    for (i = 1; i <= n; i++) {
      if (parts[i] == "" || parts[i] == ".") continue
      if (parts[i] == ".." && top > 0 && out[top] != "..") top--; else out[++top] = parts[i]
    }
    spec = out[1]
    for (i = 2; i <= top; i++) spec = spec "/" out[i]
    sub(/\.(js|ts|tsx|mjs|jsx)$/, "", spec)
    return spec
  }
  {
    line = $0
    while (match(line, /(^|[^A-Za-z_.])(from|import|require)[ \t]*\(?[ \t]*["\047`][^"\047`]+["\047`]/)) {
      spec = substr(line, RSTART, RLENGTH); line = substr(line, RSTART + RLENGTH)
      sub(/^[^"\047`]*["\047`]/, "", spec); sub(/["\047`]$/, "", spec)
      own = spec ~ /^\./
      print FILENAME "\t" FNR "\t" (own ? "own" : "package") "\t" (own ? resolve(FILENAME, spec) : spec)
    }
  }' "${SRC[@]}" "${WIDGETS[@]}") || cannot_check "reading the imports failed"
[ -n "$imports" ] || cannot_check "no imports were found, so rules 7 and 8 checked nothing"

# bad_imports <condition>: the imports for which an awk condition is true.
bad_imports() {
  awk -F '\t' -v foundation="^src/($foundation)$" -v data="^src/($data)$" '
    { file = $1; kind = $3; target = $4; module = file; sub(/\.tsx?$/, "", module) }
    '"$1"' { print file ":" $2 ": imports " target }' <<<"$imports" || cannot_check "searching the imports failed"
}
foundation='telemetry|secrets|validation|access-token|scopes|tenant|db'
data='authority|audit|embeddings|retrieval|sales|user-state'
for file in ${foundation//|/ } ${data//|/ }; do
  [ -f "src/$file.ts" ] || cannot_check "rule 8 names src/$file.ts, which doesn't exist"
done

# --- 7. Folders ---------------------------------------------------------------
hits=$(bad_imports 'file ~ /^src\// && kind == "own" && target !~ /^src\//') || exit 2
report 7 "src/ imports nothing from outside src/, such as widgets, tests, evals, scripts or db." "$hits"
hits=$(bad_imports 'file ~ /^widgets\// && target !~ /^(react|react-dom\/client|@modelcontextprotocol\/ext-apps\/react)$/') || exit 2
report 7 "Widgets import only React and the MCP Apps React helpers. They run in the user's browser." "$hits"

# --- 8. Layers ----------------------------------------------------------------
hits=$(bad_imports 'module ~ foundation && kind == "own" && target !~ foundation') || exit 2
report 8 "The foundation imports only itself." "$hits"
hits=$(bad_imports 'module ~ data && ((kind == "own" && target !~ foundation && target !~ data) || target ~ /^@modelcontextprotocol/)') || exit 2
report 8 "The data layer imports only the foundation and itself, never tools or the MCP SDK." "$hits"
hits=$(bad_imports 'target == "src/index"') || exit 2
report 8 "Nothing imports src/index.ts. It puts the server together." "$hits"

# --- 9. Logs and spans --------------------------------------------------------
only_in 9 "Only src/telemetry.ts writes logs or spans. Use logEvent() and withSpan()." "src/telemetry.ts" \
  "\bconsole(\.|\[)|\btracing\b" "${SRC[@]}"

# --- 10. The MCP server -------------------------------------------------------
only_in 10 "Only src/index.ts creates the server, so every tool gets its limits, scopes, audit and logs." "src/index.ts" \
  "new +McpServer\b|createMcpHandler\b" "${SRC[@]}"

if [ "$broken" -gt 0 ]; then
  echo
  echo "FAILED. Read ARCHITECTURE.md. Fix the code, or propose a rule change on its own."
  exit 1
fi
echo "Architecture check passed: 10 rules, ${#SRC[@]} files in src, ${#WIDGETS[@]} in widgets."
