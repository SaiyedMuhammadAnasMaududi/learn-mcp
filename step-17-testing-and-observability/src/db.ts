import { Pool } from "pg";
import { errorType, logEvent, withSpan } from "./telemetry.js";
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

/** "INSERT import_rows": enough to recognise a query, with no values in it. */
export function describeQuery(sql: string): string {
  const [, verb = "SQL"] = /^\s*(\w+)/.exec(sql) ?? [];
  const [, table = ""] = /\b(?:FROM|INTO|UPDATE)\s+([a-z_]+)/i.exec(sql) ?? [];
  return `${verb.toUpperCase()} ${table}`.trim();
}

export function createHyperdriveExecutor(connectionString: string, tier = "shared"): TenantDbExecutor {
  const pool = new Pool({
    connectionString,
    max: 5,
  });
  // Without a listener, a dropped idle connection becomes an uncaught error.
  // The next query opens a new one, so logging it is enough.
  pool.on("error", (error) => logEvent("warn", "db_idle_connection_lost", { errorType: errorType(error) }));

  return {
    async runInTenantTransaction<T>(
      orgId: string,
      fn: (tx: DbTransaction) => Promise<T>,
    ): Promise<T> {
      return withSpan("db.transaction", { "org.id": orgId, "db.tier": tier }, async () => {
        const client = await withSpan("db.connect", {}, () => pool.connect());
        try {
          await client.query("BEGIN");
          await client.query("SELECT set_config('app.tenant_id', $1, true)", [
            orgId,
          ]);

          const tx: DbTransaction = {
            async query(sql: string, params: unknown[] = []) {
              return withSpan("db.query", { "db.query.summary": describeQuery(sql) }, async (add) => {
                const res = await client.query(sql, params);
                add({ "db.response.returned_rows": res.rows.length });
                return res.rows as Record<string, unknown>[];
              });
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
      });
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

  return createHyperdriveExecutor(conn, tenant.tier);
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
