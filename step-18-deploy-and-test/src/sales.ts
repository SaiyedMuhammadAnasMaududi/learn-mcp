import { forTenant, type TenantDbExecutor } from "./db.js";

export interface ListOrdersFilter {
  startDate?: string;
  endDate?: string;
  customerId?: string;
  productId?: string;
  cursor?: string;
  limit: number;
}

export async function listOrders(
  db: TenantDbExecutor,
  orgId: string,
  filter: ListOrdersFilter,
): Promise<{ orders: Record<string, unknown>[]; nextCursor: string | null }> {
  return forTenant(db, orgId, async (tx) => {
    const params: unknown[] = [orgId];
    const conditions: string[] = ["o.org_id = $1"];

    if (filter.startDate) {
      params.push(filter.startDate);
      conditions.push(`o.order_date >= $${params.length}`);
    }
    if (filter.endDate) {
      params.push(filter.endDate);
      conditions.push(`o.order_date <= $${params.length}`);
    }
    if (filter.customerId) {
      params.push(filter.customerId);
      conditions.push(`o.customer_id = $${params.length}`);
    }
    if (filter.productId) {
      params.push(filter.productId);
      conditions.push(
        `EXISTS (SELECT 1 FROM order_items oi WHERE oi.org_id = o.org_id AND oi.order_id = o.id AND oi.product_id = $${params.length})`,
      );
    }
    if (filter.cursor) {
      params.push(filter.cursor);
      conditions.push(`o.id < $${params.length}`);
    }

    params.push(filter.limit + 1);
    const sql = `
      SELECT o.id, o.customer_id, c.name AS customer_name, o.order_date, o.status,
             COALESCE(SUM(oi.quantity * oi.unit_price_cents), 0)::bigint AS total_cents
      FROM orders o
      JOIN customers c ON c.org_id = o.org_id AND c.id = o.customer_id
      LEFT JOIN order_items oi ON oi.org_id = o.org_id AND oi.order_id = o.id
      WHERE ${conditions.join(" AND ")}
      GROUP BY o.id, o.customer_id, c.name, o.order_date, o.status
      ORDER BY o.id DESC
      LIMIT $${params.length}
    `;

    const rows = await tx.query(sql, params);
    const hasMore = rows.length > filter.limit;
    const orders = hasMore ? rows.slice(0, filter.limit) : rows;
    const nextCursor = hasMore
      ? String(orders[orders.length - 1]?.id ?? "")
      : null;

    return { orders, nextCursor };
  });
}

export async function getSalesSummary(
  db: TenantDbExecutor,
  orgId: string,
  groupBy: "month" | "product" | "customer",
): Promise<Record<string, unknown>[]> {
  return forTenant(db, orgId, async (tx) => {
    if (groupBy === "month") {
      return tx.query(
        `SELECT to_char(o.order_date, 'YYYY-MM') AS key,
                COUNT(DISTINCT o.id)::bigint AS order_count,
                COALESCE(SUM(oi.quantity * oi.unit_price_cents), 0)::bigint AS revenue_cents
         FROM orders o
         JOIN order_items oi ON oi.org_id = o.org_id AND oi.order_id = o.id
         WHERE o.org_id = $1 AND o.status <> 'cancelled'
         GROUP BY 1
         ORDER BY 1 ASC`,
        [orgId],
      );
    }

    if (groupBy === "product") {
      return tx.query(
        `SELECT p.id AS key, p.name AS label,
                COALESCE(SUM(oi.quantity), 0)::bigint AS units_sold,
                COALESCE(SUM(oi.quantity * oi.unit_price_cents), 0)::bigint AS revenue_cents
         FROM products p
         JOIN order_items oi ON oi.org_id = p.org_id AND oi.product_id = p.id
         JOIN orders o ON o.org_id = oi.org_id AND o.id = oi.order_id
         WHERE p.org_id = $1 AND o.status <> 'cancelled'
         GROUP BY p.id, p.name
         ORDER BY revenue_cents DESC`,
        [orgId],
      );
    }

    return tx.query(
      `SELECT c.id AS key, c.name AS label,
              COUNT(DISTINCT o.id)::bigint AS order_count,
              COALESCE(SUM(oi.quantity * oi.unit_price_cents), 0)::bigint AS revenue_cents
       FROM customers c
       JOIN orders o ON o.org_id = c.org_id AND o.customer_id = c.id
       JOIN order_items oi ON oi.org_id = o.org_id AND oi.order_id = o.id
       WHERE c.org_id = $1 AND o.status <> 'cancelled'
       GROUP BY c.id, c.name
       ORDER BY revenue_cents DESC`,
      [orgId],
    );
  });
}

export async function createOrder(
  db: TenantDbExecutor,
  orgId: string,
  input: {
    customerId: string;
    orderDate: string;
    items: Array<{ productId: string; quantity: number }>;
  },
): Promise<{
  ok: true;
  orderId: string;
  totalCents: number;
} | {
  ok: false;
  error: string;
}> {
  return forTenant(db, orgId, async (tx) => {
    const custRows = await tx.query(
      "SELECT id FROM customers WHERE org_id = $1 AND id = $2 LIMIT 1",
      [orgId, input.customerId],
    );
    if (custRows.length === 0) {
      // Identical message whether missing or owned by another company
      return {
        ok: false,
        error: `Resource not found: customer "${input.customerId}" does not exist.`,
      };
    }

    const orderId = `ORD-${crypto.randomUUID().slice(0, 8).toUpperCase()}`;
    await tx.query(
      "INSERT INTO orders (org_id, id, customer_id, order_date, status) VALUES ($1, $2, $3, $4, 'pending')",
      [orgId, orderId, input.customerId, input.orderDate],
    );

    let totalCents = 0;
    for (const item of input.items) {
      const prodRows = await tx.query(
        "SELECT id, catalog_price_cents FROM products WHERE org_id = $1 AND id = $2 LIMIT 1",
        [orgId, item.productId],
      );
      if (prodRows.length === 0) {
        throw new Error(
          `Resource not found: product "${item.productId}" does not exist.`,
        );
      }
      const unitPrice = Number(prodRows[0].catalog_price_cents);
      totalCents += unitPrice * item.quantity;

      await tx.query(
        "INSERT INTO order_items (org_id, order_id, product_id, quantity, unit_price_cents) VALUES ($1, $2, $3, $4, $5)",
        [orgId, orderId, item.productId, item.quantity, unitPrice],
      );
    }

    return { ok: true, orderId, totalCents };
  });
}
