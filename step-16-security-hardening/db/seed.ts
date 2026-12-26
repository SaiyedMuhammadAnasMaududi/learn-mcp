import { neon } from "@neondatabase/serverless";

const databaseUrl = process.env.DATABASE_URL;
const targetOrgId = process.env.TARGET_ORG_ID;

if (!databaseUrl || !targetOrgId) {
  console.error(
    "Usage: DATABASE_URL=... TARGET_ORG_ID=<your-org-id> npm run db:seed",
  );
  process.exit(1);
}

const sql = neon(databaseUrl);

await sql`
  INSERT INTO categories (org_id, id, name)
  SELECT ${targetOrgId}, id, name FROM categories WHERE org_id = 'org-demo'
  ON CONFLICT (org_id, id) DO NOTHING
`;

await sql`
  INSERT INTO customers (org_id, id, name, email, city)
  SELECT ${targetOrgId}, id, name, email, city FROM customers WHERE org_id = 'org-demo'
  ON CONFLICT (org_id, id) DO NOTHING
`;

await sql`
  INSERT INTO products (org_id, id, category_id, sku, name, catalog_price_cents)
  SELECT ${targetOrgId}, id, category_id, sku, name, catalog_price_cents FROM products WHERE org_id = 'org-demo'
  ON CONFLICT (org_id, id) DO NOTHING
`;

await sql`
  INSERT INTO orders (org_id, id, customer_id, order_date, status)
  SELECT ${targetOrgId}, id, customer_id, order_date, status FROM orders WHERE org_id = 'org-demo'
  ON CONFLICT (org_id, id) DO NOTHING
`;

await sql`
  INSERT INTO order_items (org_id, order_id, product_id, quantity, unit_price_cents)
  SELECT ${targetOrgId}, order_id, product_id, quantity, unit_price_cents FROM order_items WHERE org_id = 'org-demo'
  ON CONFLICT (org_id, order_id, product_id) DO NOTHING
`;

console.log(`Seeded sample sales data into org_id=${targetOrgId}`);
