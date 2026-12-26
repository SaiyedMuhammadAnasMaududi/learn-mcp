import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { Pool } from "pg";

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) {
  console.error("Missing DATABASE_URL environment variable.");
  process.exit(1);
}

const pool = new Pool({ connectionString: databaseUrl });

try {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      filename TEXT PRIMARY KEY,
      applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);

  const migrationsDir = join(import.meta.dirname, "migrations");
  const files = (await readdir(migrationsDir))
    .filter((f) => f.endsWith(".sql"))
    .sort();

  for (const file of files) {
    const existing = await pool.query(
      "SELECT filename FROM schema_migrations WHERE filename = $1",
      [file],
    );
    if (existing.rows.length > 0) {
      console.log(`Skipping already applied migration: ${file}`);
      continue;
    }

    const content = await readFile(join(migrationsDir, file), "utf8");
    await pool.query(content);
    await pool.query("INSERT INTO schema_migrations (filename) VALUES ($1)", [
      file,
    ]);
    console.log(`Applied migration: ${file}`);
  }
} finally {
  await pool.end();
}
