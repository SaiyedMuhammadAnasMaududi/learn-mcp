-- Step 05 Migration 0001: Staging flat sales table (unnormalized spreadsheet import)
CREATE SCHEMA IF NOT EXISTS staging;

CREATE TABLE IF NOT EXISTS staging.flat_sales (
  row_id SERIAL PRIMARY KEY,
  org_id TEXT NOT NULL,
  order_ref TEXT NOT NULL,
  order_date DATE NOT NULL,
  order_status TEXT NOT NULL,
  customer_name TEXT NOT NULL,
  customer_email TEXT NOT NULL,
  customer_city TEXT NOT NULL,
  product_names TEXT NOT NULL,
  category_name TEXT NOT NULL,
  unit_price_cents INTEGER NOT NULL,
  quantity INTEGER NOT NULL
);

INSERT INTO staging.flat_sales (
  org_id, order_ref, order_date, order_status,
  customer_name, customer_email, customer_city,
  product_names, category_name, unit_price_cents, quantity
) VALUES
  ('org-demo', 'ORD-1001', '2026-01-15', 'fulfilled', 'Karachi Foods', 'orders@karachifoods.pk', 'Karachi', 'Basmati Rice 5kg', 'Grains', 2400, 10),
  ('org-demo', 'ORD-1002', '2026-01-20', 'fulfilled', 'Karachi Foods', 'orders@karachifoods.pk', 'Karachi', 'Cooking Oil 5L, White Sugar 2kg', 'Pantry', 3200, 5),
  ('org-demo', 'ORD-1003', '2026-02-05', 'fulfilled', 'Lahore Grocers', 'buy@lahoregrocers.pk', 'Lahore', 'Basmati Rice 5kg', 'Grains', 2500, 12),
  ('org-demo', 'ORD-1004', '2026-02-18', 'pending', 'Islamabad Mart', 'supply@isbmart.pk', 'Islamabad', 'Green Tea 500g', 'Beverages', 1400, 20),
  ('org-demo', 'ORD-1005', '2026-03-02', 'fulfilled', 'Karachi Foods', 'orders@karachifoods.pk', 'Karachi (Clifton)', 'Basmati Rice 5kg', 'Grains', 2500, 8),
  ('org-demo', 'ORD-1006', '2026-03-14', 'cancelled', 'Multan Traders', 'ap@multantraders.pk', 'Multan', 'Red Lentils 2kg', 'Pulses', 1100, 15)
ON CONFLICT DO NOTHING;
