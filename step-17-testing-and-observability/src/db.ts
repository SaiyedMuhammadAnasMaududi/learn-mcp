import { Pool } from "pg";
import type { TenantContext } from "./tenant.js";

export interface DbTransaction {
  query(sql: string, params?: unknown[]): Promise<Record<string, unknown>[]>;
}

export interface TenantDbExecutor {
  runInTenantTransaction<T>(
    orgId: string,
    fn: (tx: DbTransaction) => Promise<T>,
  ): Promise<T>;
}

export function createHyperdriveExecutor(connectionString: string): TenantDbExecutor {
  const pool = new Pool({
    connectionString,
    max: 5,
  });
  // Without a listener, a dropped idle connection becomes an uncaught error.
  // The next query opens a new one, so logging it is enough.
  pool.on("error", (error: Error & { code?: string }) =>
    console.warn(JSON.stringify({ event: "db_idle_connection_lost", name: error.name, code: error.code })),
  );

  return {
    async runInTenantTransaction<T>(
      orgId: string,
      fn: (tx: DbTransaction) => Promise<T>,
    ): Promise<T> {
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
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
 * Tenant router: routes shared-tier companies to HYPERDRIVE (shared Neon + RLS)
 * and enterprise-tier companies to HYPERDRIVE_ENTERPRISE (dedicated Neon DB).
 */
export function resolveTenantDb(
  env: Env,
  tenant: Pick<TenantContext, "tier">,
): TenantDbExecutor {
  const conn =
    tenant.tier === "enterprise"
      ? env.HYPERDRIVE_ENTERPRISE?.connectionString
      : env.HYPERDRIVE?.connectionString;

  if (!conn) {
    throw new Error(
      `Missing database connection for tenant tier "${tenant.tier}".`,
    );
  }

  return createHyperdriveExecutor(conn);
}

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
