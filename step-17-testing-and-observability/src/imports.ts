import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { checkAuthority, currentTier, IMPORT_CLEANUP_SERVICE } from "./authority.js";
import { getCompanySettings, ORDERS_DISABLED } from "./company-tools.js";
import { insertAudit } from "./audit.js";
import { confirmAction, confirmationInput } from "./confirm.js";
import { forTenant, resolveTenantDb, type TenantDbExecutor } from "./db.js";
import { createOrderIn } from "./sales.js";
import { errorType, logEvent, withSpan } from "./telemetry.js";
import { createTenantEnvelope, type TenantContext } from "./tenant.js";
import { envelopeSchema, importId, orderDate, quantity, recordId } from "./validation.js";

const rowSchema = z.object({
  rowNumber: z.number().int().min(1).max(10_000),
  customerId: recordId,
  orderDate,
  productId: recordId,
  quantity,
});
export type CsvOrderRow = z.infer<typeof rowSchema>;

const importMessageSchema = z.object({
  envelope: envelopeSchema,
  importId,
  rows: z.array(rowSchema).min(1).max(100),
});
export type ImportQueueMessage = z.infer<typeof importMessageSchema>;

const MAX_IMPORT_ROWS = 500;
const CSV_HEADER = "customer_id,order_date,product_id,quantity";

export function parseOrderCsv(
  csvText: string,
): { ok: true; rows: CsvOrderRow[] } | { ok: false; error: string } {
  const [header, ...lines] = csvText
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);

  if (header?.toLowerCase().replace(/\s+/g, "") !== CSV_HEADER) {
    return { ok: false, error: `Invalid CSV header. Expected: ${CSV_HEADER}` };
  }
  if (lines.length === 0) return { ok: false, error: "The CSV has no data rows." };
  if (lines.length > MAX_IMPORT_ROWS) {
    return { ok: false, error: `Import up to ${MAX_IMPORT_ROWS} rows at a time.` };
  }

  const rows: CsvOrderRow[] = [];
  for (const [index, line] of lines.entries()) {
    const cells = line.split(",").map((cell) => cell.trim());
    if (cells.length !== 4) {
      return { ok: false, error: `Data row ${index + 1} must have 4 comma-separated columns.` };
    }
    const row = rowSchema.safeParse({
      rowNumber: index + 1,
      customerId: cells[0],
      orderDate: cells[1],
      productId: cells[2],
      quantity: cells[3] === "" ? undefined : Number(cells[3]),
    });
    if (!row.success) {
      // Name the column, never repeat the cell: a CSV can come from anyone.
      const issue = row.error.issues[0];
      return {
        ok: false,
        error: `Data row ${index + 1} has an invalid ${String(issue.path[0])}. ${issue.message}`,
      };
    }
    rows.push(row.data);
  }
  return { ok: true, rows };
}

/** After each row: 'processing' until every row is recorded, then 'completed' (or 'failed' if no row succeeded). */
const SET_STATUS_SQL = `UPDATE imports
   SET status = CASE
     WHEN done_rows + failed_rows < total_rows THEN 'processing'
     WHEN done_rows = 0 THEN 'failed'
     ELSE 'completed'
   END
   WHERE org_id = $1 AND id = $2 AND status <> 'cancelled'`;

/** End an import early and say why. Orders already created stay. */
async function cancelImport(
  db: TenantDbExecutor,
  orgId: string,
  id: string,
  reason: string,
): Promise<void> {
  await forTenant(db, orgId, (tx) =>
    tx.query(
      `UPDATE imports SET status = 'cancelled', errors_json = errors_json || $3::jsonb
       WHERE org_id = $1 AND id = $2 AND status IN ('queued', 'processing')`,
      [orgId, id, JSON.stringify([{ reason }])],
    ),
  );
}

export async function processImportBatch(
  env: Env,
  db: TenantDbExecutor,
  msg: ImportQueueMessage,
): Promise<{ stopped: boolean; reason?: string; processed: number }> {
  const { orgId, userId } = msg.envelope;
  let processed = 0;

  for (const row of msg.rows) {
    // Before every order, not once per message: rights can go while rows are being written.
    const auth = await checkAuthority(env, msg.envelope, "member");
    const allowed = (await getCompanySettings(env.SETTINGS, orgId)).allowOrderCreation;
    const reason = !auth.authorized ? auth.reason : !allowed ? ORDERS_DISABLED : undefined;
    if (reason) {
      await cancelImport(db, orgId, msg.importId, reason);
      return { stopped: true, reason, processed };
    }

    // The order and its "done" record are saved together, so a retry can't order twice.
    const claimed = await forTenant(db, orgId, async (tx) => {
      const claim = await tx.query(
        `INSERT INTO import_rows (org_id, import_id, row_number, status)
         SELECT org_id, id, $3::int, 'done' FROM imports
         WHERE org_id = $1 AND id = $2 AND created_by = $4 AND status <> 'cancelled'
         ON CONFLICT (org_id, import_id, row_number) DO NOTHING
         RETURNING row_number`,
        [orgId, msg.importId, row.rowNumber, userId],
      );
      if (claim.length === 0) return false; // already recorded, or the import was cancelled

      const order = await createOrderIn(tx, orgId, {
        customerId: row.customerId,
        orderDate: row.orderDate,
        items: [{ productId: row.productId, quantity: row.quantity }],
      });
      await tx.query(
        `UPDATE import_rows SET status = $4, order_id = $5, error = $6
         WHERE org_id = $1 AND import_id = $2 AND row_number = $3`,
        [
          orgId,
          msg.importId,
          row.rowNumber,
          order.ok ? "done" : "failed",
          order.ok ? order.orderId : null,
          order.ok ? null : order.error,
        ],
      );
      await tx.query(
        order.ok
          ? "UPDATE imports SET done_rows = done_rows + 1 WHERE org_id = $1 AND id = $2"
          : "UPDATE imports SET failed_rows = failed_rows + 1 WHERE org_id = $1 AND id = $2",
        [orgId, msg.importId],
      );
      await tx.query(SET_STATUS_SQL, [orgId, msg.importId]);
      return true;
    });
    if (claimed) processed++;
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
      inputSchema: z.strictObject({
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
      if (!(await getCompanySettings(env.SETTINGS, tenant.orgId)).allowOrderCreation) {
        return { isError: true, content: [{ type: "text", text: ORDERS_DISABLED }] };
      }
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
        const message: ImportQueueMessage = { envelope, importId, rows: chunk };
        await withSpan("queue.send", { "queue.name": "order-imports", "org.id": tenant.orgId }, () =>
          env.ORDER_IMPORTS.send(message),
        );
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
      inputSchema: z.strictObject({
        importId,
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
    // Queue messages are input too. A malformed one never gets better, so drop it.
    const parsed = importMessageSchema.safeParse(message.body);
    if (!parsed.success) {
      logEvent("error", "import_message_invalid", { messageId: message.id });
      message.ack();
      continue;
    }
    const { envelope, importId, rows } = parsed.data;
    const about = {
      requestId: envelope.requestId, orgId: envelope.orgId, userId: envelope.userId,
      importId, rows: rows.length, attempt: message.attempts,
    };
    const started = Date.now();
    try {
      const done = await withSpan("queue.process", { "queue.name": "order-imports", "org.id": envelope.orgId }, async () => {
        const tier = await currentTier(env, envelope.orgId);
        return processImportBatch(env, resolveTenantDb(env, { tier }), parsed.data);
      });
      logEvent("log", "import_batch", { ...about, ...done, durationMs: Date.now() - started });
      message.ack();
    } catch (error) {
      logEvent("error", "import_batch_failed", { ...about, errorType: errorType(error) });
      message.retry(); // after the last retry it goes to the dead-letter queue
    }
  }
}

/**
 * Runs as IMPORT_CLEANUP_SERVICE, with nobody's authority: it can only record
 * these rows as failed, so the import can finish. It never creates an order.
 */
export async function recordFailedRows(
  db: TenantDbExecutor,
  msg: ImportQueueMessage,
): Promise<void> {
  const { orgId } = msg.envelope;
  await forTenant(db, orgId, async (tx) => {
    let failed = 0;
    for (const { rowNumber } of msg.rows) {
      const added = await tx.query(
        `INSERT INTO import_rows (org_id, import_id, row_number, status, error)
         VALUES ($1, $2, $3, 'failed', 'Could not be saved after several tries.')
         ON CONFLICT (org_id, import_id, row_number) DO NOTHING
         RETURNING row_number`,
        [orgId, msg.importId, rowNumber],
      );
      failed += added.length; // rows that did succeed are left alone
    }
    if (failed === 0) return;
    await tx.query(
      `UPDATE imports SET failed_rows = failed_rows + $3, errors_json = errors_json || $4::jsonb
       WHERE org_id = $1 AND id = $2`,
      [
        orgId,
        msg.importId,
        failed,
        JSON.stringify([{ reason: `${failed} row(s) could not be saved.`, by: IMPORT_CLEANUP_SERVICE }]),
      ],
    );
    await tx.query(SET_STATUS_SQL, [orgId, msg.importId]);
    await insertAudit(tx, {
      orgId,
      actor: IMPORT_CLEANUP_SERVICE,
      tool: "record_failed_rows",
      target: msg.importId,
      result: "ok",
    });
  });
}

export async function closeFailedImports(
  batch: MessageBatch<ImportQueueMessage>,
  env: Env,
): Promise<void> {
  for (const message of batch.messages) {
    const parsed = importMessageSchema.safeParse(message.body);
    if (parsed.success) {
      const { envelope, importId, rows } = parsed.data;
      logEvent("error", "import_gave_up", { requestId: envelope.requestId, orgId: envelope.orgId, importId, rows: rows.length });
      const tier = await currentTier(env, parsed.data.envelope.orgId);
      await recordFailedRows(resolveTenantDb(env, { tier }), parsed.data);
    }
    message.ack();
  }
}
