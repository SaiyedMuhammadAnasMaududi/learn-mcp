-- Step 16 Migration 0007: audit log of tool calls, under forced RLS

CREATE TABLE IF NOT EXISTS audit_log (
  id BIGINT GENERATED ALWAYS AS IDENTITY,
  org_id TEXT NOT NULL,
  at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  actor TEXT NOT NULL,        -- a user ID, or a service such as service:import-cleanup
  client_id TEXT,             -- the AI app that was used
  tool TEXT NOT NULL,
  target TEXT,                -- the ID acted on, never a name, email or free text
  result TEXT NOT NULL CHECK (result IN ('ok', 'asked', 'denied', 'error')),
  duration_ms INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (org_id, id)
);
CREATE INDEX IF NOT EXISTS idx_audit_log_at ON audit_log (org_id, at DESC);

-- The app can add and read entries. It can't change or delete them, so a
-- break-in through the app can't erase its own tracks.
REVOKE ALL ON audit_log FROM PUBLIC, stockroom_app;
GRANT SELECT, INSERT ON audit_log TO stockroom_app;

ALTER TABLE audit_log ENABLE ROW LEVEL SECURITY;
ALTER TABLE audit_log FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON audit_log;
CREATE POLICY tenant_isolation ON audit_log
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));
