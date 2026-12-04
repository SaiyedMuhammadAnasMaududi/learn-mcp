-- Step 13 Migration 0006: Durable sales reports table under forced RLS

CREATE TABLE IF NOT EXISTS sales_reports (
  org_id TEXT NOT NULL,
  id TEXT NOT NULL,
  requested_by TEXT NOT NULL,
  year INTEGER NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('running', 'waiting_approval', 'published', 'cancelled', 'failed')),
  summary_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  approved_by TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  published_at TIMESTAMPTZ,
  PRIMARY KEY (org_id, id)
);

GRANT SELECT, INSERT, UPDATE, DELETE ON sales_reports TO stockroom_app;
REVOKE TRUNCATE ON sales_reports FROM PUBLIC, stockroom_app;

ALTER TABLE sales_reports ENABLE ROW LEVEL SECURITY;
ALTER TABLE sales_reports FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON sales_reports;
CREATE POLICY tenant_isolation ON sales_reports
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));
