-- Multi-business workspaces (generic install).
-- Fresh installations create businesses, phone numbers, memberships and
-- invites during first-run setup. This migration seeds no business data.
-- Re-runnable: every statement uses IF NOT EXISTS or an equivalent drop-and-recreate.

CREATE TABLE IF NOT EXISTS businesses (
  id uuid PRIMARY KEY,
  name text NOT NULL,
  slug text NOT NULL,
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL
);

CREATE UNIQUE INDEX IF NOT EXISTS businesses_slug_uidx ON businesses (slug);

CREATE TABLE IF NOT EXISTS business_memberships (
  id uuid PRIMARY KEY,
  business_id uuid NOT NULL REFERENCES businesses (id),
  user_id text NOT NULL,
  role text NOT NULL DEFAULT 'member',
  status text NOT NULL DEFAULT 'active',
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL
);

CREATE UNIQUE INDEX IF NOT EXISTS business_memberships_business_user_uidx
  ON business_memberships (business_id, user_id);
CREATE INDEX IF NOT EXISTS business_memberships_user_status_idx
  ON business_memberships (user_id, status);

CREATE TABLE IF NOT EXISTS business_membership_invites (
  id uuid PRIMARY KEY,
  business_id uuid NOT NULL REFERENCES businesses (id),
  email text NOT NULL,
  role text NOT NULL DEFAULT 'member',
  claimed_user_id text,
  claimed_at timestamptz,
  created_at timestamptz NOT NULL
);

CREATE UNIQUE INDEX IF NOT EXISTS business_membership_invites_business_email_uidx
  ON business_membership_invites (business_id, email);

CREATE TABLE IF NOT EXISTS business_phone_numbers (
  id uuid PRIMARY KEY,
  business_id uuid NOT NULL REFERENCES businesses (id),
  phone_e164 text NOT NULL,
  twilio_phone_number_sid text,
  voice_enabled boolean NOT NULL DEFAULT true,
  sms_enabled boolean NOT NULL DEFAULT true,
  is_primary boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL
);

CREATE UNIQUE INDEX IF NOT EXISTS business_phone_numbers_e164_uidx
  ON business_phone_numbers (phone_e164);
CREATE UNIQUE INDEX IF NOT EXISTS business_phone_numbers_one_primary_uidx
  ON business_phone_numbers (business_id) WHERE is_primary;

CREATE TABLE IF NOT EXISTS operator_voice_profiles (
  user_id text PRIMARY KEY,
  callback_phone_e164 text,
  cellular_calling_enabled boolean NOT NULL DEFAULT false,
  preferred_call_mode text,
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL
);

CREATE TABLE IF NOT EXISTS user_workspace_preferences (
  user_id text PRIMARY KEY,
  last_business_id uuid REFERENCES businesses (id),
  updated_at timestamptz NOT NULL
);





ALTER TABLE conversations ADD COLUMN IF NOT EXISTS business_id uuid;
ALTER TABLE messages ADD COLUMN IF NOT EXISTS business_id uuid;
ALTER TABLE calls ADD COLUMN IF NOT EXISTS business_id uuid;
ALTER TABLE calls ADD COLUMN IF NOT EXISTS business_phone_number_id uuid;
ALTER TABLE calls ADD COLUMN IF NOT EXISTS caller_id_e164 text;
ALTER TABLE calls ADD COLUMN IF NOT EXISTS operator_callback_last4 text;
ALTER TABLE campaigns ADD COLUMN IF NOT EXISTS business_id uuid;
ALTER TABLE send_requests ADD COLUMN IF NOT EXISTS business_id uuid;
ALTER TABLE attachments ADD COLUMN IF NOT EXISTS business_id uuid;
ALTER TABLE sms_suppressions ADD COLUMN IF NOT EXISTS business_id uuid;
ALTER TABLE suppression_events ADD COLUMN IF NOT EXISTS business_id uuid;
ALTER TABLE audit_events ADD COLUMN IF NOT EXISTS business_id uuid;


UPDATE messages AS m
SET business_id = c.business_id
FROM conversations AS c
WHERE m.conversation_id = c.id AND m.business_id IS NULL;

UPDATE calls AS c
SET business_id = v.business_id
FROM conversations AS v
WHERE c.conversation_id = v.id AND c.business_id IS NULL;



UPDATE send_requests AS s
SET business_id = c.business_id
FROM conversations AS c
WHERE s.conversation_id = c.id AND s.business_id IS NULL;

UPDATE attachments AS a
SET business_id = c.business_id
FROM conversations AS c
WHERE a.conversation_id = c.id AND a.business_id IS NULL;



ALTER TABLE conversations ALTER COLUMN business_id SET NOT NULL;
ALTER TABLE messages ALTER COLUMN business_id SET NOT NULL;
ALTER TABLE calls ALTER COLUMN business_id SET NOT NULL;
ALTER TABLE campaigns ALTER COLUMN business_id SET NOT NULL;
ALTER TABLE send_requests ALTER COLUMN business_id SET NOT NULL;
ALTER TABLE attachments ALTER COLUMN business_id SET NOT NULL;
ALTER TABLE sms_suppressions ALTER COLUMN business_id SET NOT NULL;
ALTER TABLE suppression_events ALTER COLUMN business_id SET NOT NULL;

ALTER TABLE conversations DROP CONSTRAINT IF EXISTS conversations_business_id_fkey;
ALTER TABLE conversations
  ADD CONSTRAINT conversations_business_id_fkey FOREIGN KEY (business_id) REFERENCES businesses (id);
ALTER TABLE messages DROP CONSTRAINT IF EXISTS messages_business_id_fkey;
ALTER TABLE messages
  ADD CONSTRAINT messages_business_id_fkey FOREIGN KEY (business_id) REFERENCES businesses (id);
ALTER TABLE calls DROP CONSTRAINT IF EXISTS calls_business_id_fkey;
ALTER TABLE calls
  ADD CONSTRAINT calls_business_id_fkey FOREIGN KEY (business_id) REFERENCES businesses (id);
ALTER TABLE calls DROP CONSTRAINT IF EXISTS calls_business_phone_number_id_fkey;
ALTER TABLE calls
  ADD CONSTRAINT calls_business_phone_number_id_fkey FOREIGN KEY (business_phone_number_id) REFERENCES business_phone_numbers (id);
ALTER TABLE campaigns DROP CONSTRAINT IF EXISTS campaigns_business_id_fkey;
ALTER TABLE campaigns
  ADD CONSTRAINT campaigns_business_id_fkey FOREIGN KEY (business_id) REFERENCES businesses (id);
ALTER TABLE send_requests DROP CONSTRAINT IF EXISTS send_requests_business_id_fkey;
ALTER TABLE send_requests
  ADD CONSTRAINT send_requests_business_id_fkey FOREIGN KEY (business_id) REFERENCES businesses (id);
ALTER TABLE attachments DROP CONSTRAINT IF EXISTS attachments_business_id_fkey;
ALTER TABLE attachments
  ADD CONSTRAINT attachments_business_id_fkey FOREIGN KEY (business_id) REFERENCES businesses (id);
ALTER TABLE sms_suppressions DROP CONSTRAINT IF EXISTS sms_suppressions_business_id_fkey;
ALTER TABLE sms_suppressions
  ADD CONSTRAINT sms_suppressions_business_id_fkey FOREIGN KEY (business_id) REFERENCES businesses (id);
ALTER TABLE suppression_events DROP CONSTRAINT IF EXISTS suppression_events_business_id_fkey;
ALTER TABLE suppression_events
  ADD CONSTRAINT suppression_events_business_id_fkey FOREIGN KEY (business_id) REFERENCES businesses (id);

DROP INDEX IF EXISTS conversations_remote_phone_e164_uidx;
CREATE UNIQUE INDEX IF NOT EXISTS conversations_business_phone_uidx
  ON conversations (business_id, remote_phone_e164);
CREATE INDEX IF NOT EXISTS conversations_business_last_message_idx
  ON conversations (business_id, last_message_at DESC NULLS LAST);

CREATE INDEX IF NOT EXISTS messages_business_created_idx ON messages (business_id, created_at);
CREATE INDEX IF NOT EXISTS calls_business_created_idx ON calls (business_id, created_at DESC);
CREATE INDEX IF NOT EXISTS campaigns_business_created_idx ON campaigns (business_id, created_at DESC);
CREATE INDEX IF NOT EXISTS send_requests_business_idx ON send_requests (business_id, created_at DESC);

ALTER TABLE sms_suppressions DROP CONSTRAINT IF EXISTS sms_suppressions_pkey;
ALTER TABLE sms_suppressions ADD PRIMARY KEY (business_id, phone_e164);

CREATE INDEX IF NOT EXISTS suppression_events_business_phone_idx
  ON suppression_events (business_id, phone_e164);
