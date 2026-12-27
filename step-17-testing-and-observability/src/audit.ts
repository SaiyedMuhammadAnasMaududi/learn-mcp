import { forTenant, type DbTransaction, type TenantDbExecutor } from "./db.js";

/** Who did what, when, and how it ended. IDs only: no names, emails, arguments or results. */
export interface AuditEntry {
  orgId: string;
  /** A user ID, or a service identity for work with nobody behind it. */
  actor: string;
  clientId?: string;
  tool: string;
  /** The ID acted on, if there was one. */
  target?: string;
  /** "asked" means the tool stopped to ask for confirmation. */
  result: "ok" | "asked" | "denied" | "error";
  durationMs?: number;
}

export async function insertAudit(tx: DbTransaction, entry: AuditEntry): Promise<void> {
  await tx.query(
    `INSERT INTO audit_log (org_id, actor, client_id, tool, target, result, duration_ms)
     VALUES ($1, $2, $3, $4, $5, $6, $7)`,
    [
      entry.orgId,
      entry.actor,
      entry.clientId ?? null,
      entry.tool,
      entry.target ?? null,
      entry.result,
      entry.durationMs ?? 0,
    ],
  );
}

/**
 * Write to the log line first, then the database. A failed write never undoes
 * or hides the tool's result, but it is logged so someone can notice.
 */
export async function recordAudit(db: TenantDbExecutor, entry: AuditEntry): Promise<void> {
  console.log(JSON.stringify({ event: "tool_call", ...entry }));
  try {
    await forTenant(db, entry.orgId, (tx) => insertAudit(tx, entry));
  } catch (error) {
    const { name, code } = (error ?? {}) as { name?: string; code?: string };
    console.error(JSON.stringify({ event: "audit_write_failed", tool: entry.tool, name, code }));
  }
}
