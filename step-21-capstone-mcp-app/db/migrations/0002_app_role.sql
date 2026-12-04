-- The Worker must never connect as the Neon owner role: on Neon, neondb_owner
-- belongs to neon_superuser and has BYPASSRLS, so row-level security would be
-- silently skipped. This connector role has no BYPASSRLS and only the rights
-- the tools need. Set its password separately (ALTER ROLE ... PASSWORD) and
-- put it only in the Hyperdrive config, never in this file.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'stockroom_app') THEN
    CREATE ROLE stockroom_app NOINHERIT LOGIN NOBYPASSRLS;
  END IF;
END
$$;

GRANT USAGE ON SCHEMA public TO stockroom_app;
GRANT SELECT, INSERT, UPDATE, DELETE
  ON suppliers, inventory_products, stock_movements, purchase_orders, purchase_order_items
  TO stockroom_app;
REVOKE TRUNCATE
  ON suppliers, inventory_products, stock_movements, purchase_orders, purchase_order_items
  FROM PUBLIC, stockroom_app;
