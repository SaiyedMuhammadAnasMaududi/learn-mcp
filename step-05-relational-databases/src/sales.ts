import { neon } from "@neondatabase/serverless";

export type QueryRunner = (
  sql: string,
  params: unknown[],
) => Promise<Record<string, unknown>[]>;

export function createNeonQueryRunner(databaseUrl: string): QueryRunner {
  const client = neon(databaseUrl);
  return async (queryText: string, params: unknown[]) => {
    const rows = await client.query(queryText, params);
    return rows as Record<string, unknown>[];
  };
}

export const BUSINESS_QUESTIONS = [
  "monthly_revenue",
  "top_products",
  "best_customers",
  "revenue_by_category",
  "average_order_value",
  "order_status_breakdown",
  "top_cities",
  "repeat_customers",
  "low_performing_products",
  "recent_orders",
] as const;

export type BusinessQuestion = (typeof BUSINESS_QUESTIONS)[number];

export const QUESTION_SQL: Record<
  BusinessQuestion,
  { description: string; sql: string }
> = {
  monthly_revenue: {
    description: "Total fulfilled revenue by month (cents).",
    sql: `SELECT to_char(o.order_date, 'YYYY-MM') AS month,
                 SUM(oi.quantity * oi.unit_price_cents)::bigint AS revenue_cents
          FROM orders o
          JOIN order_items oi ON oi.org_id = o.org_id AND oi.order_id = o.id
          WHERE o.org_id = $1 AND o.status = 'fulfilled'
          GROUP BY 1
          ORDER BY 1 ASC`,
  },
  top_products: {
    description: "Top products by total units sold and revenue.",
    sql: `SELECT p.id, p.name, SUM(oi.quantity)::bigint AS units_sold,
                 SUM(oi.quantity * oi.unit_price_cents)::bigint AS revenue_cents
          FROM order_items oi
          JOIN orders o ON o.org_id = oi.org_id AND o.id = oi.order_id
          JOIN products p ON p.org_id = oi.org_id AND p.id = oi.product_id
          WHERE oi.org_id = $1 AND o.status <> 'cancelled'
          GROUP BY p.id, p.name
          ORDER BY revenue_cents DESC`,
  },
  best_customers: {
    description: "Customers ranked by total fulfilled spend.",
    sql: `SELECT c.id, c.name, c.city,
                 COUNT(DISTINCT o.id)::bigint AS order_count,
                 SUM(oi.quantity * oi.unit_price_cents)::bigint AS total_spend_cents
          FROM customers c
          JOIN orders o ON o.org_id = c.org_id AND o.customer_id = c.id
          JOIN order_items oi ON oi.org_id = o.org_id AND oi.order_id = o.id
          WHERE c.org_id = $1 AND o.status = 'fulfilled'
          GROUP BY c.id, c.name, c.city
          ORDER BY total_spend_cents DESC`,
  },
  revenue_by_category: {
    description: "Fulfilled revenue grouped by product category.",
    sql: `SELECT cat.name AS category,
                 SUM(oi.quantity * oi.unit_price_cents)::bigint AS revenue_cents
          FROM categories cat
          JOIN products p ON p.org_id = cat.org_id AND p.category_id = cat.id
          JOIN order_items oi ON oi.org_id = p.org_id AND oi.product_id = p.id
          JOIN orders o ON o.org_id = oi.org_id AND o.id = oi.order_id
          WHERE cat.org_id = $1 AND o.status = 'fulfilled'
          GROUP BY cat.name
          ORDER BY revenue_cents DESC`,
  },
  average_order_value: {
    description: "Average fulfilled order value in cents.",
    sql: `SELECT ROUND(AVG(order_total))::bigint AS avg_order_cents
          FROM (
            SELECT o.id, SUM(oi.quantity * oi.unit_price_cents) AS order_total
            FROM orders o
            JOIN order_items oi ON oi.org_id = o.org_id AND oi.order_id = o.id
            WHERE o.org_id = $1 AND o.status = 'fulfilled'
            GROUP BY o.id
          ) totals`,
  },
  order_status_breakdown: {
    description: "Order counts grouped by status.",
    sql: `SELECT status, COUNT(*)::bigint AS order_count
          FROM orders
          WHERE org_id = $1
          GROUP BY status
          ORDER BY order_count DESC`,
  },
  top_cities: {
    description: "Cities ranked by fulfilled revenue.",
    sql: `SELECT c.city,
                 SUM(oi.quantity * oi.unit_price_cents)::bigint AS revenue_cents
          FROM customers c
          JOIN orders o ON o.org_id = c.org_id AND o.customer_id = c.id
          JOIN order_items oi ON oi.org_id = o.org_id AND oi.order_id = o.id
          WHERE c.org_id = $1 AND o.status = 'fulfilled'
          GROUP BY c.city
          ORDER BY revenue_cents DESC`,
  },
  repeat_customers: {
    description: "Customers with 2 or more non-cancelled orders.",
    sql: `SELECT c.id, c.name, COUNT(o.id)::bigint AS order_count
          FROM customers c
          JOIN orders o ON o.org_id = c.org_id AND o.customer_id = c.id
          WHERE c.org_id = $1 AND o.status <> 'cancelled'
          GROUP BY c.id, c.name
          HAVING COUNT(o.id) >= 2
          ORDER BY order_count DESC`,
  },
  low_performing_products: {
    description: "Products with fewest fulfilled units sold.",
    sql: `SELECT p.id, p.name,
                 COALESCE(SUM(oi.quantity), 0)::bigint AS units_sold
          FROM products p
          LEFT JOIN order_items oi ON oi.org_id = p.org_id AND oi.product_id = p.id
          LEFT JOIN orders o ON o.org_id = oi.org_id AND o.id = oi.order_id AND o.status = 'fulfilled'
          WHERE p.org_id = $1
          GROUP BY p.id, p.name
          ORDER BY units_sold ASC`,
  },
  recent_orders: {
    description: "Most recent 10 orders with customer name and status.",
    sql: `SELECT o.id, o.order_date, o.status, c.name AS customer_name
          FROM orders o
          JOIN customers c ON c.org_id = o.org_id AND c.id = o.customer_id
          WHERE o.org_id = $1
          ORDER BY o.order_date DESC, o.id DESC
          LIMIT 10`,
  },
};

export const SCHEMA_DESCRIPTION = {
  normalForm: "3NF (with intentional unit_price_cents copy on order_items)",
  tables: [
    {
      name: "customers",
      primaryKey: ["org_id", "id"],
      columns: ["org_id", "id", "name", "email", "city", "created_at"],
    },
    {
      name: "categories",
      primaryKey: ["org_id", "id"],
      columns: ["org_id", "id", "name"],
    },
    {
      name: "products",
      primaryKey: ["org_id", "id"],
      foreignKeys: ["(org_id, category_id) -> categories(org_id, id)"],
      columns: [
        "org_id",
        "id",
        "category_id",
        "sku",
        "name",
        "catalog_price_cents",
      ],
    },
    {
      name: "orders",
      primaryKey: ["org_id", "id"],
      foreignKeys: ["(org_id, customer_id) -> customers(org_id, id)"],
      columns: ["org_id", "id", "customer_id", "order_date", "status", "created_at"],
    },
    {
      name: "order_items",
      primaryKey: ["org_id", "order_id", "product_id"],
      foreignKeys: [
        "(org_id, order_id) -> orders(org_id, id)",
        "(org_id, product_id) -> products(org_id, id)",
      ],
      columns: ["org_id", "order_id", "product_id", "quantity", "unit_price_cents"],
    },
  ],
};

export async function runBusinessQuestion(
  query: QueryRunner,
  orgId: string,
  question: BusinessQuestion,
): Promise<{ description: string; rows: Record<string, unknown>[] }> {
  const entry = QUESTION_SQL[question];
  const rows = await query(entry.sql, [orgId]);
  return { description: entry.description, rows };
}

export async function compareDesigns(
  query: QueryRunner,
  orgId: string,
  aspect: "customer_cities" | "multi_product_rows" | "historical_price",
): Promise<{
  aspect: string;
  flatRows: Record<string, unknown>[];
  normalizedRows: Record<string, unknown>[];
  anomalyExplanation: string;
}> {
  if (aspect === "customer_cities") {
    const flatRows = await query(
      `SELECT customer_name, COUNT(DISTINCT customer_city)::bigint AS distinct_cities,
              STRING_AGG(DISTINCT customer_city, ', ') AS cities
       FROM staging.flat_sales
       WHERE org_id = $1
       GROUP BY customer_name`,
      [orgId],
    );
    const normalizedRows = await query(
      `SELECT name AS customer_name, city
       FROM customers
       WHERE org_id = $1
       ORDER BY name`,
      [orgId],
    );
    return {
      aspect,
      flatRows,
      normalizedRows,
      anomalyExplanation:
        "Update anomaly: staging.flat_sales lets the same customer ('Karachi Foods') appear with both 'Karachi' and 'Karachi (Clifton)', whereas 3NF stores city once in customers.",
    };
  }

  if (aspect === "multi_product_rows") {
    const flatRows = await query(
      `SELECT order_ref, product_names, quantity, unit_price_cents
       FROM staging.flat_sales
       WHERE org_id = $1 AND product_names LIKE '%,%'`,
      [orgId],
    );
    const normalizedRows = await query(
      `SELECT oi.order_id, p.name AS product_name, oi.quantity, oi.unit_price_cents
       FROM order_items oi
       JOIN products p ON p.org_id = oi.org_id AND p.id = oi.product_id
       WHERE oi.org_id = $1 AND oi.order_id = 'ORD-1002'`,
      [orgId],
    );
    return {
      aspect,
      flatRows,
      normalizedRows,
      anomalyExplanation:
        "1NF violation: staging.flat_sales packs multiple products into one comma-separated cell ('Cooking Oil 5L, White Sugar 2kg'), making per-product revenue impossible without splitting into order_items.",
    };
  }

  const flatRows = await query(
    `SELECT order_ref, product_names, unit_price_cents
     FROM staging.flat_sales
     WHERE org_id = $1 AND product_names = 'Basmati Rice 5kg'
     ORDER BY order_date`,
    [orgId],
  );
  const normalizedRows = await query(
    `SELECT oi.order_id, p.name, oi.unit_price_cents AS sold_price_cents, p.catalog_price_cents
     FROM order_items oi
     JOIN products p ON p.org_id = oi.org_id AND p.id = oi.product_id
     WHERE oi.org_id = $1 AND p.id = 'prod-rice'`,
    [orgId],
  );
  return {
    aspect,
    flatRows,
    normalizedRows,
    anomalyExplanation:
      "Intentional 3NF exception: order_items.unit_price_cents keeps the historical sale price (2400 cents on ORD-1001) even after products.catalog_price_cents changed to 2500.",
  };
}
