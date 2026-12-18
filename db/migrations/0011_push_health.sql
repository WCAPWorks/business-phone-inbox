-- Additive device diagnostics only. Compatible with the previous application.
-- No message, membership, customer or calling data changes.
ALTER TABLE push_subscriptions ADD COLUMN IF NOT EXISTS last_delivery_status integer;
--> statement-breakpoint
ALTER TABLE push_subscriptions ADD COLUMN IF NOT EXISTS last_delivery_at timestamptz;
