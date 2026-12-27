import { forTenant, type DbTransaction, type TenantDbExecutor } from "./db.js";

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
      // The cursor is the last order on the previous page. Dates repeat, so the ID breaks ties.
      conditions.push(
        `(o.order_date, o.id) < (SELECT order_date, id FROM orders WHERE org_id = $1 AND id = $${params.length})`,
      );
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
      ORDER BY o.order_date DESC, o.id DESC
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

export interface OrderInput {
  customerId: string;
  orderDate: string;
  items: Array<{ productId: string; quantity: number }>;
}

type Failure = { ok: false; error: string };
type PricedOrder = {
  ok: true;
  customerName: string;
  totalCents: number;
  lines: Array<{ productId: string; quantity: number; unitPriceCents: number }>;
};
type CreatedOrder = { ok: true; orderId: string; totalCents: number };

/** Check the customer and every product before anything is written. */
async function priceOrder(
  tx: DbTransaction,
  orgId: string,
  input: OrderInput,
): Promise<PricedOrder | Failure> {
  const [customer] = await tx.query(
    "SELECT id, name FROM customers WHERE org_id = $1 AND id = $2 LIMIT 1",
    [orgId, input.customerId],
  );
  if (!customer) {
    // Identical message whether missing or owned by another company
    return {
      ok: false,
      error: `Resource not found: customer "${input.customerId}" does not exist.`,
    };
  }

  const lines: PricedOrder["lines"] = [];
  for (const { productId, quantity } of input.items) {
    const [product] = await tx.query(
      "SELECT id, catalog_price_cents FROM products WHERE org_id = $1 AND id = $2 LIMIT 1",
      [orgId, productId],
    );
    if (!product) {
      return { ok: false, error: `Resource not found: product "${productId}" does not exist.` };
    }
    lines.push({ productId, quantity, unitPriceCents: Number(product.catalog_price_cents) });
  }
  return {
    ok: true,
    customerName: String(customer.name),
    totalCents: lines.reduce((sum, line) => sum + line.unitPriceCents * line.quantity, 0),
    lines,
  };
}

/** What an order would cost, for the confirmation. Writes nothing. */
export async function previewOrder(
  db: TenantDbExecutor,
  orgId: string,
  input: OrderInput,
): Promise<PricedOrder | Failure> {
  return forTenant(db, orgId, (tx) => priceOrder(tx, orgId, input));
}

/** Create an order inside a transaction the caller already opened. */
export async function createOrderIn(
  tx: DbTransaction,
  orgId: string,
  input: OrderInput,
): Promise<CreatedOrder | Failure> {
  const priced = await priceOrder(tx, orgId, input);
  if (!priced.ok) return priced;

  const orderId = `ORD-${crypto.randomUUID().slice(0, 8).toUpperCase()}`;
  await tx.query(
    "INSERT INTO orders (org_id, id, customer_id, order_date, status) VALUES ($1, $2, $3, $4, 'pending')",
    [orgId, orderId, input.customerId, input.orderDate],
  );
  for (const line of priced.lines) {
    await tx.query(
      "INSERT INTO order_items (org_id, order_id, product_id, quantity, unit_price_cents) VALUES ($1, $2, $3, $4, $5)",
      [orgId, orderId, line.productId, line.quantity, line.unitPriceCents],
    );
  }
  return { ok: true, orderId, totalCents: priced.totalCents };
}

export async function createOrder(
  db: TenantDbExecutor,
  orgId: string,
  input: OrderInput,
): Promise<CreatedOrder | Failure> {
  return forTenant(db, orgId, (tx) => createOrderIn(tx, orgId, input));
}
