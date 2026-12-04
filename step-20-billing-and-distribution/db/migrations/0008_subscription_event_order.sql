-- Step 20 Migration 0008: make Stripe webhooks safe to deliver twice or out of order.
--
-- Stripe delivers events at least once and does not promise their order. We
-- keep the creation time and id of the last event applied to each company, and
-- the upsert in src/billing.ts only applies an event that is newer.

ALTER TABLE company_subscriptions
  ADD COLUMN IF NOT EXISTS last_stripe_event_at BIGINT NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS last_stripe_event_id TEXT;
