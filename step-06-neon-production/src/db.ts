import { Pool } from "pg";

export interface DbTransaction {
  query(sql: string, params?: unknown[]): Promise<Record<string, unknown>[]>;
}

export interface TenantDbExecutor {
  runInTenantTransaction<T>(
    orgId: string,
    fn: (tx: DbTransaction) => Promise<T>,
  ): Promise<T>;
}

/**
 * Create a Hyperdrive-backed (or direct DATABASE_URL) Postgres executor.
 * Hyperdrive query caching must be disabled so tenant-scoped transactions
 * never return another company's cached rows.
 */
export function createHyperdriveExecutor(connectionString: string): TenantDbExecutor {
  const pool = new Pool({
    connectionString,
    max: 5,
  });

  return {
    async runInTenantTransaction<T>(
      orgId: string,
      fn: (tx: DbTransaction) => Promise<T>,
    ): Promise<T> {
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        // Local to this transaction only (3rd arg = true) so pooled connections
        // never leak app.tenant_id to a subsequent request.
        await client.query("SELECT set_config('app.tenant_id', $1, true)", [
          orgId,
        ]);

        const tx: DbTransaction = {
          async query(sql: string, params: unknown[] = []) {
            const res = await client.query(sql, params);
            return res.rows as Record<string, unknown>[];
          },
        };

        const result = await fn(tx);
        await client.query("COMMIT");
        return result;
      } catch (err) {
        await client.query("ROLLBACK");
        throw err;
      } finally {
        client.release();
      }
    },
  };
}

/**
 * Every database access in a tool MUST go through forTenant(executor, orgId, fn)
 * so app.tenant_id is bound to the current transaction from the verified token.
 */
export async function forTenant<T>(
  executor: TenantDbExecutor,
  orgId: string,
  fn: (tx: DbTransaction) => Promise<T>,
): Promise<T> {
  if (!orgId) {
    throw new Error("Missing tenant orgId; failing closed.");
  }
  return executor.runInTenantTransaction(orgId, fn);
}
