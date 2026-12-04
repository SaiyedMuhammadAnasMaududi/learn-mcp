import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { neon } from "@neondatabase/serverless";

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) {
  console.error("Missing DATABASE_URL environment variable.");
  process.exit(1);
}

const sql = neon(databaseUrl);

await sql`
  CREATE TABLE IF NOT EXISTS schema_migrations (
    filename TEXT PRIMARY KEY,
    applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  )
`;

const migrationsDir = join(import.meta.dirname, "migrations");
const files = (await readdir(migrationsDir))
  .filter((f) => f.endsWith(".sql"))
  .sort();

for (const file of files) {
  const existing = await sql`
    SELECT filename FROM schema_migrations WHERE filename = ${file}
  `;
  if (existing.length > 0) {
    console.log(`Skipping already applied migration: ${file}`);
    continue;
  }

  const content = await readFile(join(migrationsDir, file), "utf8");
  const statements = content
    .split(";")
    .map((s) => s.trim())
    .filter(Boolean);

  for (const stmt of statements) {
    await sql.query(stmt);
  }
  await sql`INSERT INTO schema_migrations (filename) VALUES (${file})`;
  console.log(`Applied migration: ${file}`);
}
