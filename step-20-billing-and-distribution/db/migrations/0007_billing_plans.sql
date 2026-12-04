-- Step 20 Migration 0007: Billing plans & per-company subscriptions under forced RLS

CREATE TABLE IF NOT EXISTS plans (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  monthly_call_limit INTEGER NOT NULL,
  price_cents INTEGER NOT NULL
);

INSERT INTO plans (id, name, monthly_call_limit, price_cents) VALUES
  ('free', 'Free', 100, 0),
  ('pro', 'Pro', 5000, 4900),
  ('team', 'Team', 25000, 14900)
ON CONFLICT (id) DO NOTHING;

CREATE TABLE IF NOT EXISTS company_subscriptions (
  org_id TEXT PRIMARY KEY,
  plan_id TEXT NOT NULL REFERENCES plans(id),
  stripe_customer_id TEXT,
  stripe_subscription_id TEXT,
  status TEXT NOT NULL DEFAULT 'active',
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

GRANT SELECT ON plans TO stockroom_app;
GRANT SELECT, INSERT, UPDATE ON company_subscriptions TO stockroom_app;
REVOKE TRUNCATE ON plans, company_subscriptions FROM PUBLIC, stockroom_app;

ALTER TABLE company_subscriptions ENABLE ROW LEVEL SECURITY;
ALTER TABLE company_subscriptions FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON company_subscriptions;
CREATE POLICY tenant_isolation ON company_subscriptions
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));
