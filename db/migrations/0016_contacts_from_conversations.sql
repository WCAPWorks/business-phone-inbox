-- Backfill address-book contacts from existing conversations.
-- Contacts created manually keep their details and are never overwritten.
INSERT INTO contacts (id, business_id, phone_e164, display_name, created_at, updated_at)
SELECT
  gen_random_uuid(),
  c.business_id,
  c.remote_phone_e164,
  NULLIF(substr(btrim(c.display_name), 1, 120), ''),
  c.created_at,
  GREATEST(c.updated_at, c.created_at)
FROM conversations c
ON CONFLICT (business_id, phone_e164) DO UPDATE
  SET display_name = COALESCE(contacts.display_name, EXCLUDED.display_name)
  WHERE contacts.display_name IS NULL AND EXCLUDED.display_name IS NOT NULL;
