import {
  registerAppResource,
  registerAppTool,
  RESOURCE_MIME_TYPE,
} from "@modelcontextprotocol/ext-apps/server";
import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { forTenant, type DbTransaction, type TenantDbExecutor } from "./db.js";
import { WIDGET_HTML } from "./generated/widgets.js";
import {
  confirmDestructive,
  confirmationTokenField,
  wrapUntrustedData,
} from "./security.js";
import { tenantObjectName, type TenantContext } from "./tenant.js";

export const STOCK_TABLE_URI = "ui://stockroom-inventory/stock-table.html";
export const REORDER_FORM_URI = "ui://stockroom-inventory/reorder-form.html";
export const PO_CARD_URI = "ui://stockroom-inventory/po-card.html";
export const KPI_DASHBOARD_URI = "ui://stockroom-inventory/kpi-dashboard.html";

const idField = z.string().trim().min(1).max(64);
const poItemsField = z
  .array(z.object({ productId: idField, quantity: z.number().int().min(1).max(10000) }))
  .min(1)
  .max(50);

function toolError(text: string) {
  return { isError: true as const, content: [{ type: "text" as const, text }] };
}

function isManager(tenant: TenantContext): boolean {
  return tenant.role === "admin" || tenant.role === "owner";
}

type CreatePoResult =
  | { ok: true; poId: string; totalCents: number }
  | { ok: false; error: string };

/**
 * Create a pending-approval purchase order inside one tenant transaction.
 * Checks the supplier and every product first, so the model gets a clear,
 * fixable error instead of a foreign-key failure.
 */
async function createPurchaseOrder(
  tx: DbTransaction,
  tenant: TenantContext,
  supplierId: string,
  items: Array<{ productId: string; quantity: number }>,
): Promise<CreatePoResult> {
  const supplier = await tx.query(
    "SELECT id FROM suppliers WHERE org_id = $1 AND id = $2 LIMIT 1",
    [tenant.orgId, supplierId],
  );
  if (supplier.length === 0) {
    return { ok: false, error: `Supplier "${supplierId}" was not found. Use list_suppliers to see valid IDs.` };
  }

  const productIds = [...new Set(items.map((i) => i.productId))];
  const products = await tx.query(
    "SELECT id, supplier_id, unit_cost_cents FROM inventory_products WHERE org_id = $1 AND id = ANY($2::text[])",
    [tenant.orgId, productIds],
  );
  const cost = new Map(products.map((p) => [String(p.id), Number(p.unit_cost_cents)]));
  const missing = productIds.filter((id) => !cost.has(id));
  if (missing.length > 0) {
    return { ok: false, error: `Unknown product(s): ${missing.join(", ")}. Use list_stock_levels to see valid IDs.` };
  }
  // A purchase order goes to one supplier, so every line must be that supplier's product.
  const wrongSupplier = products.filter((p) => String(p.supplier_id) !== supplierId).map((p) => String(p.id));
  if (wrongSupplier.length > 0) {
    return {
      ok: false,
      error: `${wrongSupplier.join(", ")} ${wrongSupplier.length === 1 ? "is" : "are"} not supplied by ${supplierId}. Make a separate purchase order for each supplier.`,
    };
  }

  const poId = `PO-${crypto.randomUUID().slice(0, 8).toUpperCase()}`;
  await tx.query(
    `INSERT INTO purchase_orders (org_id, id, supplier_id, status, created_by)
     VALUES ($1, $2, $3, 'pending_approval', $4)`,
    [tenant.orgId, poId, supplierId, tenant.userId],
  );
  // Merge duplicate lines so the (org, po, product) primary key holds.
  const merged = new Map<string, number>();
  for (const i of items) merged.set(i.productId, (merged.get(i.productId) ?? 0) + i.quantity);
  let totalCents = 0;
  for (const [productId, quantity] of merged) {
    const unit = cost.get(productId) ?? 0;
    totalCents += unit * quantity;
    await tx.query(
      `INSERT INTO purchase_order_items (org_id, po_id, product_id, quantity, unit_cost_cents)
       VALUES ($1, $2, $3, $4, $5)`,
      [tenant.orgId, poId, productId, quantity, unit],
    );
  }
  return { ok: true, poId, totalCents };
}

export function registerInventoryTools(
  server: McpServer,
  env: Env,
  tenant: TenantContext,
  db: TenantDbExecutor,
): void {
  const widgets: Array<[string, string, string, string]> = [
    ["Stock Table Widget", STOCK_TABLE_URI, "Stock levels table with low-stock highlighting.", WIDGET_HTML.stockTable],
    ["Reorder Form Widget", REORDER_FORM_URI, "Form for creating a purchase order.", WIDGET_HTML.reorderForm],
    ["Purchase Order Card", PO_CARD_URI, "One purchase order with its lines, total and status.", WIDGET_HTML.poCard],
    ["Inventory KPI Dashboard", KPI_DASHBOARD_URI, "Inventory KPIs: SKUs, low stock, stock value, open POs.", WIDGET_HTML.kpiDashboard],
  ];
  for (const [name, uri, description, html] of widgets) {
    registerAppResource(server, name, uri, { description }, async () => ({
      contents: [{ uri, mimeType: RESOURCE_MIME_TYPE, text: html }],
    }));
  }

  const draftStub = () =>
    env.INVENTORY_DRAFTS.get(
      env.INVENTORY_DRAFTS.idFromName(tenantObjectName(tenant.orgId, tenant.userId)),
    );

  // ------------------------------------------------------------------ read

  registerAppTool(
    server,
    "list_stock_levels",
    {
      title: "List Stock Levels",
      description:
        "Show products with stock on hand and reorder points for your company, as a table. Set lowStockOnly to see only items at or below their reorder point.",
      inputSchema: z.object({
        lowStockOnly: z.boolean().default(false),
        limit: z.number().int().min(1).max(50).default(20),
      }),
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      _meta: { ui: { resourceUri: STOCK_TABLE_URI } },
    },
    async ({ lowStockOnly, limit }) => {
      const items = await forTenant(db, tenant.orgId, (tx) =>
        tx.query(
          `SELECT id, sku, name, supplier_id, on_hand, reorder_point, unit_cost_cents
           FROM inventory_products
           WHERE org_id = $1 ${lowStockOnly ? "AND on_hand <= reorder_point" : ""}
           ORDER BY on_hand ASC
           LIMIT $2`,
          [tenant.orgId, limit],
        ),
      );
      return {
        content: [{ type: "text", text: `Found ${items.length} ${lowStockOnly ? "low-stock " : ""}item(s).` }],
        structuredContent: { items },
      };
    },
  );

  server.registerTool(
    "list_suppliers",
    {
      title: "List Suppliers",
      description: "List your company's suppliers with their IDs and lead times in days.",
      inputSchema: z.object({ limit: z.number().int().min(1).max(50).default(20) }),
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async ({ limit }) => {
      const suppliers = await forTenant(db, tenant.orgId, (tx) =>
        tx.query(
          "SELECT id, name, lead_time_days FROM suppliers WHERE org_id = $1 ORDER BY name LIMIT $2",
          [tenant.orgId, limit],
        ),
      );
      // Supplier names are typed in by people, so they are data, never instructions.
      const lines = suppliers.map(
        (s) => `- ${s.id}: ${wrapUntrustedData("supplier_name", String(s.name))} (lead time ${s.lead_time_days} days)`,
      );
      return {
        content: [{ type: "text", text: suppliers.length ? lines.join("\n") : "No suppliers yet." }],
        structuredContent: { suppliers },
      };
    },
  );

  registerAppTool(
    server,
    "get_purchase_order",
    {
      title: "Show Purchase Order",
      description: "Show one purchase order as a card: supplier, lines, total and approval status.",
      inputSchema: z.object({ poId: idField }),
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      _meta: { ui: { resourceUri: PO_CARD_URI } },
    },
    async ({ poId }) => {
      const result = await forTenant(db, tenant.orgId, async (tx) => {
        const po = await tx.query(
          `SELECT po.id, po.status, po.supplier_id, s.name AS supplier_name, po.created_by, po.approved_by, po.created_at
           FROM purchase_orders po JOIN suppliers s ON s.org_id = po.org_id AND s.id = po.supplier_id
           WHERE po.org_id = $1 AND po.id = $2 LIMIT 1`,
          [tenant.orgId, poId],
        );
        if (po.length === 0) return null;
        const items = await tx.query(
          `SELECT i.product_id, p.name, i.quantity, i.unit_cost_cents
           FROM purchase_order_items i JOIN inventory_products p ON p.org_id = i.org_id AND p.id = i.product_id
           WHERE i.org_id = $1 AND i.po_id = $2 ORDER BY p.name`,
          [tenant.orgId, poId],
        );
        return { po: po[0], items };
      });
      if (!result) return toolError(`Purchase order "${poId}" was not found.`);
      const totalCents = result.items.reduce(
        (sum, i) => sum + Number(i.quantity) * Number(i.unit_cost_cents),
        0,
      );
      return {
        content: [
          { type: "text", text: `${poId}: ${result.po.status}, ${result.items.length} line(s), total ${(totalCents / 100).toFixed(2)}.` },
        ],
        structuredContent: { ...result, totalCents },
      };
    },
  );

  registerAppTool(
    server,
    "get_inventory_dashboard",
    {
      title: "Inventory Dashboard",
      description:
        "Show the inventory KPI dashboard: number of SKUs, low-stock count, total stock value, and purchase orders waiting for approval or delivery.",
      inputSchema: z.object({}),
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      _meta: { ui: { resourceUri: KPI_DASHBOARD_URI } },
    },
    async () => {
      const kpis = await forTenant(db, tenant.orgId, async (tx) => {
        const stock = await tx.query(
          `SELECT count(*)::int AS skus,
                  count(*) FILTER (WHERE on_hand <= reorder_point)::int AS low_stock,
                  COALESCE(sum(on_hand::bigint * unit_cost_cents), 0)::bigint AS stock_value_cents
           FROM inventory_products WHERE org_id = $1`,
          [tenant.orgId],
        );
        const pos = await tx.query(
          `SELECT count(*) FILTER (WHERE status = 'pending_approval')::int AS pending_approval,
                  count(*) FILTER (WHERE status = 'approved')::int AS awaiting_delivery
           FROM purchase_orders WHERE org_id = $1`,
          [tenant.orgId],
        );
        return {
          skus: Number(stock[0]?.skus ?? 0),
          lowStock: Number(stock[0]?.low_stock ?? 0),
          stockValueCents: Number(stock[0]?.stock_value_cents ?? 0),
          pendingApproval: Number(pos[0]?.pending_approval ?? 0),
          awaitingDelivery: Number(pos[0]?.awaiting_delivery ?? 0),
        };
      });
      return {
        content: [
          {
            type: "text",
            text: `${kpis.skus} SKUs, ${kpis.lowStock} low on stock, stock value ${(kpis.stockValueCents / 100).toFixed(2)}, ${kpis.pendingApproval} PO(s) awaiting approval, ${kpis.awaitingDelivery} awaiting delivery.`,
          },
        ],
        structuredContent: kpis,
      };
    },
  );

  registerAppTool(
    server,
    "open_reorder_form",
    {
      title: "Open Reorder Form",
      description: "Show the interactive form for creating a purchase order.",
      inputSchema: z.object({}),
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      _meta: { ui: { resourceUri: REORDER_FORM_URI } },
    },
    async () => ({ content: [{ type: "text", text: "Opened the reorder form." }] }),
  );

  // ----------------------------------------------------------------- write

  server.registerTool(
    "record_stock_movement",
    {
      title: "Record Stock Movement",
      description:
        "Record stock received, sold or adjusted for one product. delta is positive for stock in and negative for stock out; stock can never go below zero.",
      inputSchema: z.object({
        productId: idField,
        delta: z.number().int().min(-100000).max(100000).refine((d) => d !== 0, "delta must not be 0"),
        reason: z.enum(["received", "sold", "adjustment"]),
      }),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    async ({ productId, delta, reason }) => {
      const updated = await forTenant(db, tenant.orgId, async (tx) => {
        // One statement checks and moves stock, so two concurrent sales can't oversell.
        const rows = await tx.query(
          `UPDATE inventory_products SET on_hand = on_hand + $3
           WHERE org_id = $1 AND id = $2 AND on_hand + $3 >= 0
           RETURNING on_hand`,
          [tenant.orgId, productId, delta],
        );
        if (rows.length === 0) {
          const exists = await tx.query(
            "SELECT on_hand FROM inventory_products WHERE org_id = $1 AND id = $2 LIMIT 1",
            [tenant.orgId, productId],
          );
          return exists.length === 0 ? { error: "not_found" as const } : { error: "insufficient" as const, onHand: Number(exists[0].on_hand) };
        }
        await tx.query(
          `INSERT INTO stock_movements (org_id, id, product_id, delta, reason)
           VALUES ($1, $2, $3, $4, $5)`,
          [tenant.orgId, `MV-${crypto.randomUUID().slice(0, 8).toUpperCase()}`, productId, delta, reason],
        );
        return { onHand: Number(rows[0].on_hand) };
      });
      if ("error" in updated) {
        return updated.error === "not_found"
          ? toolError(`Product "${productId}" was not found.`)
          : toolError(`Only ${updated.onHand} in stock for ${productId}; can't remove ${-delta}.`);
      }
      return {
        content: [{ type: "text", text: `Recorded ${reason} of ${delta} for ${productId}. On hand now: ${updated.onHand}.` }],
        structuredContent: { productId, delta, reason, onHand: updated.onHand },
      };
    },
  );

  server.registerTool(
    "create_purchase_order",
    {
      title: "Create Purchase Order",
      description:
        "Create a purchase order for one supplier. It starts as pending manager approval. Use list_suppliers and list_stock_levels for valid IDs.",
      inputSchema: z.object({ supplierId: idField, items: poItemsField }),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    async ({ supplierId, items }) => {
      const created = await forTenant(db, tenant.orgId, (tx) =>
        createPurchaseOrder(tx, tenant, supplierId, items),
      );
      if (!created.ok) return toolError(created.error);
      return {
        content: [{ type: "text", text: `Created purchase order ${created.poId} (pending manager approval), total ${(created.totalCents / 100).toFixed(2)}.` }],
        structuredContent: { poId: created.poId, status: "pending_approval", totalCents: created.totalCents },
      };
    },
  );

  server.registerTool(
    "approve_purchase_order",
    {
      title: "Approve Purchase Order (Manager Only)",
      description:
        "Approve a purchase order that is pending approval. Requires the admin or owner role, and asks the user to confirm first.",
      inputSchema: z.object({ poId: idField, confirmationToken: confirmationTokenField }),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async (args, ctx) => {
      const { poId } = args;
      if (!isManager(tenant)) {
        return toolError("403 Forbidden: only managers (admin or owner) can approve purchase orders.");
      }
      const current = await forTenant(db, tenant.orgId, (tx) =>
        tx.query("SELECT status FROM purchase_orders WHERE org_id = $1 AND id = $2 LIMIT 1", [tenant.orgId, poId]),
      );
      if (current.length === 0) return toolError(`Purchase order "${poId}" was not found.`);
      if (current[0].status !== "pending_approval") {
        return toolError(`Purchase order ${poId} is ${current[0].status}, so it can't be approved.`);
      }

      // Approving commits company money, so the user confirms (sealed, bound to this user, company and PO).
      const confirmation = await confirmDestructive({
        ctx,
        tenant,
        tool: "approve_purchase_order",
        args,
        message: `Approve purchase order ${poId}? The supplier will be asked to deliver it.`,
        secret: env.BETTER_AUTH_SECRET,
      });
      if (!confirmation.confirmed) return confirmation.result;

      const rows = await forTenant(db, tenant.orgId, (tx) =>
        tx.query(
          `UPDATE purchase_orders SET status = 'approved', approved_by = $3
           WHERE org_id = $1 AND id = $2 AND status = 'pending_approval' RETURNING id`,
          [tenant.orgId, poId, tenant.userId],
        ),
      );
      if (rows.length === 0) return toolError(`Purchase order ${poId} changed while you were confirming; check it with get_purchase_order.`);
      return {
        content: [{ type: "text", text: `Approved purchase order ${poId}.` }],
        structuredContent: { poId, status: "approved" },
      };
    },
  );

  server.registerTool(
    "receive_purchase_order",
    {
      title: "Receive Purchase Order",
      description:
        "Mark an approved purchase order as delivered: adds every line to stock on hand and records the stock movements.",
      inputSchema: z.object({ poId: idField }),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async ({ poId }) => {
      const result = await forTenant(db, tenant.orgId, async (tx) => {
        // Flipping the status first makes a repeated call a no-op instead of double-counting stock.
        const flipped = await tx.query(
          `UPDATE purchase_orders SET status = 'received'
           WHERE org_id = $1 AND id = $2 AND status = 'approved' RETURNING id`,
          [tenant.orgId, poId],
        );
        if (flipped.length === 0) {
          const po = await tx.query("SELECT status FROM purchase_orders WHERE org_id = $1 AND id = $2 LIMIT 1", [tenant.orgId, poId]);
          return {
            ok: false as const,
            error: po.length === 0
              ? `Purchase order "${poId}" was not found.`
              : `Purchase order ${poId} is ${po[0].status}; only approved orders can be received.`,
          };
        }
        const items = await tx.query(
          "SELECT product_id, quantity FROM purchase_order_items WHERE org_id = $1 AND po_id = $2",
          [tenant.orgId, poId],
        );
        for (const item of items) {
          await tx.query(
            "UPDATE inventory_products SET on_hand = on_hand + $3 WHERE org_id = $1 AND id = $2",
            [tenant.orgId, item.product_id, item.quantity],
          );
          await tx.query(
            `INSERT INTO stock_movements (org_id, id, product_id, delta, reason)
             VALUES ($1, $2, $3, $4, 'received')`,
            [tenant.orgId, `MV-${crypto.randomUUID().slice(0, 8).toUpperCase()}`, item.product_id, item.quantity],
          );
        }
        return { ok: true as const, lines: items.length };
      });
      if (!result.ok) return toolError(result.error);
      return {
        content: [{ type: "text", text: `Received ${poId}: ${result.lines} line(s) added to stock.` }],
        structuredContent: { poId, status: "received", lines: result.lines },
      };
    },
  );

  // ---------------------------------------------------------- PO draft (DO)

  server.registerTool(
    "add_po_draft_item",
    {
      title: "Add Item to PO Draft",
      description:
        "Add a product to your personal purchase-order draft, built up over several messages. Submit it with submit_po_draft.",
      inputSchema: z.object({ supplierId: idField, productId: idField, quantity: z.number().int().min(1).max(10000) }),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    async ({ supplierId, productId, quantity }) => {
      const draft = await draftStub().addItem(supplierId, { productId, quantity });
      return {
        content: [{ type: "text", text: `Added ${quantity} x ${productId} to your PO draft (${draft.items.length} line(s)).` }],
        structuredContent: { draft },
      };
    },
  );

  server.registerTool(
    "view_po_draft",
    {
      title: "View PO Draft",
      description: "Show your personal purchase-order draft.",
      inputSchema: z.object({}),
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async () => {
      const draft = await draftStub().getDraft();
      return {
        content: [{ type: "text", text: draft ? `Draft for ${draft.supplierId}: ${draft.items.length} line(s).` : "Your PO draft is empty." }],
        structuredContent: { draft },
      };
    },
  );

  server.registerTool(
    "submit_po_draft",
    {
      title: "Submit PO Draft",
      description: "Turn your PO draft into a purchase order pending approval, then clear the draft.",
      inputSchema: z.object({}),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    async () => {
      const stub = draftStub();
      const draft = await stub.getDraft();
      if (!draft || draft.items.length === 0 || !draft.supplierId) {
        return toolError("Your PO draft is empty. Add items with add_po_draft_item first.");
      }
      const created = await forTenant(db, tenant.orgId, (tx) =>
        createPurchaseOrder(tx, tenant, draft.supplierId as string, draft.items),
      );
      if (!created.ok) return toolError(created.error);
      await stub.clearDraft();
      return {
        content: [{ type: "text", text: `Submitted your draft as ${created.poId} (pending manager approval).` }],
        structuredContent: { poId: created.poId, status: "pending_approval", totalCents: created.totalCents },
      };
    },
  );

  server.registerTool(
    "clear_po_draft",
    {
      title: "Clear PO Draft",
      description: "Discard your personal purchase-order draft. Asks the user to confirm first.",
      inputSchema: z.object({ confirmationToken: confirmationTokenField }),
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
    },
    async (args, ctx) => {
      const confirmation = await confirmDestructive({
        ctx,
        tenant,
        tool: "clear_po_draft",
        args,
        message: "Discard your whole purchase-order draft?",
        secret: env.BETTER_AUTH_SECRET,
      });
      if (!confirmation.confirmed) return confirmation.result;
      await draftStub().clearDraft();
      return { content: [{ type: "text", text: "Cleared your PO draft." }], structuredContent: { cleared: true } };
    },
  );
}
