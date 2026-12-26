// Live cross-tenant check against a real Neon database.
//
// The vitest suite runs against stubs, so it cannot prove that Postgres
// row-level security is actually enforced. This script does: it connects with
// DATABASE_URL (the owner role, which may SET ROLE), switches to the
// stockroom_app connector role inside a transaction that is always rolled
// back, and checks what that role can see and write.
//
// Usage: DATABASE_URL=postgresql://neondb_owner:...@.../neondb npm run db:rls-check
import { Client } from "pg";

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) {
  console.error("Missing DATABASE_URL environment variable.");
  process.exit(1);
}

const BUSINESS_TABLES = [
  "customers", "categories", "products", "orders", "order_items",
  "policy_documents", "policy_passages", "imports", "import_rows", "sales_reports", "audit_log",
];
const client = new Client({ connectionString: databaseUrl });
let failures = 0;

function check(ok: boolean, label: string): void {
  console.log(`${ok ? "PASS" : "FAIL"}  ${label}`);
  if (!ok) failures++;
}

await client.connect();
try {
  const role = await client.query(
    "SELECT rolbypassrls FROM pg_roles WHERE rolname = 'stockroom_app'",
  );
  check(role.rows.length === 1, "connector role stockroom_app exists");
  check(role.rows[0]?.rolbypassrls === false, "stockroom_app has no BYPASSRLS");

  // Every table with a company column must be on the list above, and protected.
  const tables = await client.query(
    `SELECT c.relname AS name, c.relrowsecurity AND c.relforcerowsecurity AS forced
     FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
     JOIN pg_attribute a ON a.attrelid = c.oid AND a.attname = 'org_id' AND NOT a.attisdropped
     WHERE n.nspname = 'public' AND c.relkind = 'r' ORDER BY 1`,
  );
  for (const { name, forced } of tables.rows) check(forced, `${name}: row-level security is forced`);
  for (const table of BUSINESS_TABLES) {
    check(tables.rows.some((row) => row.name === table), `${table} exists`);
  }

  const orgs = await client.query("SELECT DISTINCT org_id FROM orders ORDER BY 1 LIMIT 1");
  const orgA: string = orgs.rows[0]?.org_id ?? "org-demo";
  const orgB = `org-rls-check-${Date.now()}`;

  await client.query("BEGIN");
  // PostgreSQL 16+ needs membership before SET ROLE. GRANT is transactional,
  // so the final ROLLBACK removes it again and the check leaves nothing behind.
  await client.query("GRANT stockroom_app TO CURRENT_USER WITH INHERIT FALSE, SET TRUE");
  await client.query("SET LOCAL ROLE stockroom_app");

  // 1. No tenant set: every business table must look empty.
  for (const table of BUSINESS_TABLES) {
    const r = await client.query(`SELECT count(*)::int AS n FROM ${table}`);
    check(r.rows[0].n === 0, `no tenant set: ${table} returns 0 rows`);
  }

  // 2. Tenant A set: only tenant A's rows are visible.
  await client.query("SELECT set_config('app.tenant_id', $1, true)", [orgA]);
  for (const table of BUSINESS_TABLES) {
    const r = await client.query(
      `SELECT count(*)::int AS n FROM ${table} WHERE org_id <> $1`,
      [orgA],
    );
    check(r.rows[0].n === 0, `tenant ${orgA}: ${table} shows no other company's rows`);
  }

  // 3. Tenant A cannot write a row that belongs to tenant B (WITH CHECK).
  await client.query("SAVEPOINT cross_write");
  let blocked = false;
  try {
    await client.query(
      "INSERT INTO categories (org_id, id, name) VALUES ($1, 'rls-check', 'RLS check')",
      [orgB],
    );
  } catch {
    blocked = true;
  }
  await client.query("ROLLBACK TO SAVEPOINT cross_write");
  check(blocked, `tenant ${orgA} cannot insert a row for another company`);

  // The audit log can be added to, but never edited or erased by the app.
  for (const sql of ["UPDATE audit_log SET tool = 'x'", "DELETE FROM audit_log"]) {
    await client.query("SAVEPOINT audit");
    const refused = await client.query(sql).then(() => false, () => true);
    await client.query("ROLLBACK TO SAVEPOINT audit");
    check(refused, `the app can't ${sql.split(" ")[0]} the audit log`);
  }

  // 4. Tenant B (no data) sees nothing of tenant A.
  await client.query("SELECT set_config('app.tenant_id', $1, true)", [orgB]);
  const leak = await client.query("SELECT count(*)::int AS n FROM orders");
  check(leak.rows[0].n === 0, `tenant ${orgB} sees 0 of ${orgA}'s orders`);
} finally {
  await client.query("ROLLBACK").catch(() => undefined);
  await client.end();
}

console.log(failures === 0 ? "\nAll RLS checks passed." : `\n${failures} RLS check(s) failed.`);
process.exit(failures === 0 ? 0 : 1);
