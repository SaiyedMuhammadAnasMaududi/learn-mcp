-- Step 05 Migration 0002: Normalized 3NF sales schema (company-owned keys)

CREATE TABLE IF NOT EXISTS customers (
  org_id TEXT NOT NULL,
  id TEXT NOT NULL,
  name TEXT NOT NULL,
  email TEXT NOT NULL,
  city TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (org_id, id),
  UNIQUE (org_id, email)
);

CREATE TABLE IF NOT EXISTS categories (
  org_id TEXT NOT NULL,
  id TEXT NOT NULL,
  name TEXT NOT NULL,
  PRIMARY KEY (org_id, id),
  UNIQUE (org_id, name)
);

CREATE TABLE IF NOT EXISTS products (
  org_id TEXT NOT NULL,
  id TEXT NOT NULL,
  category_id TEXT NOT NULL,
  sku TEXT NOT NULL,
  name TEXT NOT NULL,
  catalog_price_cents INTEGER NOT NULL CHECK (catalog_price_cents >= 0),
  PRIMARY KEY (org_id, id),
  UNIQUE (org_id, sku),
  FOREIGN KEY (org_id, category_id) REFERENCES categories (org_id, id) ON DELETE RESTRICT
);

CREATE TABLE IF NOT EXISTS orders (
  org_id TEXT NOT NULL,
  id TEXT NOT NULL,
  customer_id TEXT NOT NULL,
  order_date DATE NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('pending', 'confirmed', 'fulfilled', 'cancelled')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (org_id, id),
  FOREIGN KEY (org_id, customer_id) REFERENCES customers (org_id, id) ON DELETE RESTRICT
);

-- unit_price_cents is intentionally copied onto order_items (deliberate 3NF exception)
-- so historical order totals never shift when catalog_price_cents is updated later.
CREATE TABLE IF NOT EXISTS order_items (
  org_id TEXT NOT NULL,
  order_id TEXT NOT NULL,
  product_id TEXT NOT NULL,
  quantity INTEGER NOT NULL CHECK (quantity > 0),
  unit_price_cents INTEGER NOT NULL CHECK (unit_price_cents >= 0),
  PRIMARY KEY (org_id, order_id, product_id),
  FOREIGN KEY (org_id, order_id) REFERENCES orders (org_id, id) ON DELETE CASCADE,
  FOREIGN KEY (org_id, product_id) REFERENCES products (org_id, id) ON DELETE RESTRICT
);

-- Seed demo company ('org-demo')
INSERT INTO categories (org_id, id, name) VALUES
  ('org-demo', 'cat-grains', 'Grains'),
  ('org-demo', 'cat-pantry', 'Pantry'),
  ('org-demo', 'cat-bev', 'Beverages'),
  ('org-demo', 'cat-pulses', 'Pulses')
ON CONFLICT (org_id, id) DO NOTHING;

INSERT INTO customers (org_id, id, name, email, city) VALUES
  ('org-demo', 'cust-kf', 'Karachi Foods', 'orders@karachifoods.pk', 'Karachi'),
  ('org-demo', 'cust-lg', 'Lahore Grocers', 'buy@lahoregrocers.pk', 'Lahore'),
  ('org-demo', 'cust-im', 'Islamabad Mart', 'supply@isbmart.pk', 'Islamabad'),
  ('org-demo', 'cust-mt', 'Multan Traders', 'ap@multantraders.pk', 'Multan')
ON CONFLICT (org_id, id) DO NOTHING;

INSERT INTO products (org_id, id, category_id, sku, name, catalog_price_cents) VALUES
  ('org-demo', 'prod-rice', 'cat-grains', 'GRN-RICE-5K', 'Basmati Rice 5kg', 2500),
  ('org-demo', 'prod-oil', 'cat-pantry', 'PAN-OIL-5L', 'Cooking Oil 5L', 3200),
  ('org-demo', 'prod-sugar', 'cat-pantry', 'PAN-SUG-2K', 'White Sugar 2kg', 900),
  ('org-demo', 'prod-tea', 'cat-bev', 'BEV-TEA-500', 'Green Tea 500g', 1400),
  ('org-demo', 'prod-lentils', 'cat-pulses', 'PUL-LEN-2K', 'Red Lentils 2kg', 1100)
ON CONFLICT (org_id, id) DO NOTHING;

INSERT INTO orders (org_id, id, customer_id, order_date, status) VALUES
  ('org-demo', 'ORD-1001', 'cust-kf', '2026-01-15', 'fulfilled'),
  ('org-demo', 'ORD-1002', 'cust-kf', '2026-01-20', 'fulfilled'),
  ('org-demo', 'ORD-1003', 'cust-lg', '2026-02-05', 'fulfilled'),
  ('org-demo', 'ORD-1004', 'cust-im', '2026-02-18', 'pending'),
  ('org-demo', 'ORD-1005', 'cust-kf', '2026-03-02', 'fulfilled'),
  ('org-demo', 'ORD-1006', 'cust-mt', '2026-03-14', 'cancelled')
ON CONFLICT (org_id, id) DO NOTHING;

INSERT INTO order_items (org_id, order_id, product_id, quantity, unit_price_cents) VALUES
  ('org-demo', 'ORD-1001', 'prod-rice', 10, 2400),
  ('org-demo', 'ORD-1002', 'prod-oil', 5, 3200),
  ('org-demo', 'ORD-1002', 'prod-sugar', 5, 900),
  ('org-demo', 'ORD-1003', 'prod-rice', 12, 2500),
  ('org-demo', 'ORD-1004', 'prod-tea', 20, 1400),
  ('org-demo', 'ORD-1005', 'prod-rice', 8, 2500),
  ('org-demo', 'ORD-1006', 'prod-lentils', 15, 1100)
ON CONFLICT (org_id, order_id, product_id) DO NOTHING;
