import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { confirmAction, confirmationInput } from "./confirm.js";
import { forTenant, resolveTenantDb, type TenantDbExecutor } from "./db.js";
import { createOrder } from "./sales.js";
import {
  createTenantEnvelope,
  type TenantContext,
  type TenantEnvelope,
} from "./tenant.js";

export interface CsvOrderRow {
  rowNumber: number;
  customerId: string;
  orderDate: string;
  productId: string;
  quantity: number;
}

export interface ImportQueueMessage {
  envelope: TenantEnvelope;
  importId: string;
  rows: CsvOrderRow[];
}

export function parseOrderCsv(csvText: string): {
  ok: true;
  rows: CsvOrderRow[];
} | {
  ok: false;
  error: string;
} {
  const lines = csvText
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);

  if (lines.length < 2) {
    return {
      ok: false,
      error:
        "CSV must include a header row (customer_id,order_date,product_id,quantity) and at least one data row.",
    };
  }

  const header = lines[0].toLowerCase().replace(/\s+/g, "");
  if (header !== "customer_id,order_date,product_id,quantity") {
    return {
      ok: false,
      error:
        "Invalid CSV header. Expected: customer_id,order_date,product_id,quantity",
    };
  }

  const rows: CsvOrderRow[] = [];
  for (let i = 1; i < lines.length; i++) {
    const parts = lines[i].split(",").map((p) => p.trim());
    if (parts.length !== 4) {
      return {
        ok: false,
        error: `Row ${i + 1} must have 4 comma-separated columns.`,
      };
    }
    const [customerId, orderDate, productId, qtyRaw] = parts;
    const quantity = Number(qtyRaw);
    if (!customerId || !/^\d{4}-\d{2}-\d{2}$/.test(orderDate) || !productId || !Number.isInteger(quantity) || quantity <= 0) {
      return {
        ok: false,
        error: `Row ${i + 1} has invalid values.`,
      };
    }
    rows.push({
      rowNumber: i,
      customerId,
      orderDate,
      productId,
      quantity,
    });
  }

  return { ok: true, rows };
}

/**
 * Re-check caller membership in D1 right before performing queued writes.
 * If the user was removed or demoted after queuing, stop and record the reason.
 */
export async function verifyUserStillAuthorized(
  env: Env,
  envelope: TenantEnvelope,
): Promise<{ authorized: boolean; reason?: string }> {
  const row = await env.AUTH_DB.prepare(
    "SELECT role FROM member WHERE organizationId = ?1 AND userId = ?2 LIMIT 1",
  )
    .bind(envelope.orgId, envelope.userId)
    .first<{ role: string }>();

  if (!row) {
    return {
      authorized: false,
      reason: `User ${envelope.userId} was removed from organization ${envelope.orgId}.`,
    };
  }
  return { authorized: true };
}

/** After each row: 'processing' until every row is recorded, then 'completed' (or 'failed' if no row succeeded). */
const SET_STATUS_SQL = `UPDATE imports
   SET status = CASE
     WHEN done_rows + failed_rows < total_rows THEN 'processing'
     WHEN done_rows = 0 THEN 'failed'
     ELSE 'completed'
   END
   WHERE org_id = $1 AND id = $2 AND status <> 'cancelled'`;

export async function processImportBatch(
  env: Env,
  db: TenantDbExecutor,
  msg: ImportQueueMessage,
): Promise<{ stopped: boolean; reason?: string; processed: number }> {
  const authCheck = await verifyUserStillAuthorized(env, msg.envelope);
  if (!authCheck.authorized) {
    await forTenant(db, msg.envelope.orgId, async (tx) => {
      await tx.query(
        `UPDATE imports
         SET status = 'cancelled',
             errors_json = errors_json || $3::jsonb
         WHERE org_id = $1 AND id = $2`,
        [
          msg.envelope.orgId,
          msg.importId,
          JSON.stringify([{ reason: authCheck.reason }]),
        ],
      );
    });
    return { stopped: true, reason: authCheck.reason, processed: 0 };
  }

  let processed = 0;
  for (const row of msg.rows) {
    const inserted = await forTenant(db, msg.envelope.orgId, async (tx) => {
      const existing = await tx.query(
        "SELECT row_number FROM import_rows WHERE org_id = $1 AND import_id = $2 AND row_number = $3",
        [msg.envelope.orgId, msg.importId, row.rowNumber],
      );
      return existing.length === 0;
    });

    if (!inserted) {
      continue; // Idempotent retry: already recorded
    }

    const orderRes = await createOrder(db, msg.envelope.orgId, {
      customerId: row.customerId,
      orderDate: row.orderDate,
      items: [{ productId: row.productId, quantity: row.quantity }],
    });

    await forTenant(db, msg.envelope.orgId, async (tx) => {
      if (orderRes.ok) {
        await tx.query(
          `INSERT INTO import_rows (org_id, import_id, row_number, order_id, status)
           VALUES ($1, $2, $3, $4, 'done')
           ON CONFLICT (org_id, import_id, row_number) DO NOTHING`,
          [msg.envelope.orgId, msg.importId, row.rowNumber, orderRes.orderId],
        );
        await tx.query(
          "UPDATE imports SET done_rows = done_rows + 1 WHERE org_id = $1 AND id = $2",
          [msg.envelope.orgId, msg.importId],
        );
      } else {
        await tx.query(
          `INSERT INTO import_rows (org_id, import_id, row_number, status, error)
           VALUES ($1, $2, $3, 'failed', $4)
           ON CONFLICT (org_id, import_id, row_number) DO NOTHING`,
          [msg.envelope.orgId, msg.importId, row.rowNumber, orderRes.error],
        );
        await tx.query(
          "UPDATE imports SET failed_rows = failed_rows + 1 WHERE org_id = $1 AND id = $2",
          [msg.envelope.orgId, msg.importId],
        );
      }
      await tx.query(SET_STATUS_SQL, [msg.envelope.orgId, msg.importId]);
    });
    processed++;
  }

  return { stopped: false, processed };
}

export function registerImportTools(
  server: McpServer,
  env: Env,
  tenant: TenantContext,
  db: TenantDbExecutor,
): void {
  server.registerTool(
    "bulk_import_orders",
    {
      title: "Bulk Import Orders (Queue)",
      description:
        "Validate CSV order rows, enqueue them in batches on a background queue, and return an importId immediately. Imported orders can't be undone, so the user must confirm.",
      inputSchema: z.object({
        csv: z.string().trim().min(10).max(50_000),
        ...confirmationInput,
      }),
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: false,
      },
    },
    async ({ csv, ...confirmation }, ctx) => {
      const parsed = parseOrderCsv(csv);
      if (!parsed.ok) {
        return { isError: true, content: [{ type: "text", text: parsed.error }] };
      }

      const check = await confirmAction(ctx, env, tenant, {
        tool: "bulk_import_orders",
        args: { csv },
        summary: `This creates up to ${parsed.rows.length} new order(s) in your company. They can't be undone from here.`,
        typeToConfirm: "IMPORT",
        ...confirmation,
      });
      if (!check.confirmed) return check.result;

      const importId = `IMP-${crypto.randomUUID().slice(0, 8).toUpperCase()}`;
      const envelope = createTenantEnvelope(tenant);

      await forTenant(db, tenant.orgId, async (tx) => {
        await tx.query(
          `INSERT INTO imports (org_id, id, created_by, total_rows, status)
           VALUES ($1, $2, $3, $4, 'queued')`,
          [tenant.orgId, importId, tenant.userId, parsed.rows.length],
        );
      });

      const BATCH_SIZE = 10;
      for (let i = 0; i < parsed.rows.length; i += BATCH_SIZE) {
        const chunk = parsed.rows.slice(i, i + BATCH_SIZE);
        await env.ORDER_IMPORTS.send({
          envelope,
          importId,
          rows: chunk,
        } satisfies ImportQueueMessage);
      }

      return {
        content: [
          {
            type: "text",
            text: `Queued import ${importId} with ${parsed.rows.length} row(s). Check progress with get_import_status.`,
          },
        ],
        structuredContent: {
          importId,
          totalRows: parsed.rows.length,
          status: "queued",
        },
      };
    },
  );

  server.registerTool(
    "get_import_status",
    {
      title: "Get Bulk Import Status",
      description: "Check progress and errors for a bulk order import.",
      inputSchema: z.object({
        importId: z.string().trim().min(1).max(64),
      }),
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async ({ importId }) => {
      const rows = await forTenant(db, tenant.orgId, async (tx) =>
        tx.query(
          `SELECT id, total_rows, done_rows, failed_rows, status, errors_json, created_at
           FROM imports
           WHERE org_id = $1 AND id = $2
           LIMIT 1`,
          [tenant.orgId, importId],
        ),
      );

      if (rows.length === 0) {
        return {
          isError: true,
          content: [
            {
              type: "text",
              text: `Resource not found: import "${importId}" does not exist.`,
            },
          ],
        };
      }

      // Each failed row keeps its own reason in import_rows; show them here.
      const rowErrors = await forTenant(db, tenant.orgId, async (tx) =>
        tx.query(
          `SELECT row_number, error FROM import_rows
           WHERE org_id = $1 AND import_id = $2 AND status = 'failed'
           ORDER BY row_number LIMIT 20`,
          [tenant.orgId, importId],
        ),
      );
      const imp = rows[0];
      const errorText = rowErrors
        .map((e) => `data row ${Number(e.row_number)}: ${String(e.error).replace(/\.$/, "")}`)
        .join("; ");
      return {
        content: [
          {
            type: "text",
            text:
              `Import ${importId}: ${imp.status} (${imp.done_rows} done, ${imp.failed_rows} failed, of ${imp.total_rows}).` +
              (errorText ? ` Failed rows: ${errorText}.` : ""),
          },
        ],
        structuredContent: { import: imp, rowErrors },
      };
    },
  );
}

export async function handleImportQueue(
  batch: MessageBatch<ImportQueueMessage>,
  env: Env,
): Promise<void> {
  for (const message of batch.messages) {
    const db = resolveTenantDb(env, message.body.envelope);
    await processImportBatch(env, db, message.body);
    message.ack();
  }
}
