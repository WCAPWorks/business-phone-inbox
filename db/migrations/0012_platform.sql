-- Generic platform capabilities: first-run bootstrap, workspace voice
-- settings, invitation links, conversation collaboration, contacts,
-- saved replies, scheduled messages, and voicemail.
-- Re-runnable: every statement uses IF NOT EXISTS or an equivalent guard.
-- Additive only: existing private deployments keep their data and roles.

CREATE TABLE IF NOT EXISTS installation_state (
  id integer PRIMARY KEY,
  initialized_at timestamptz,
  initialized_by_user_id text,
  created_at timestamptz NOT NULL DEFAULT now()
);

INSERT INTO installation_state (id) VALUES (1) ON CONFLICT (id) DO NOTHING;

-- Existing deployments already have businesses, so they are initialized and
-- the bootstrap claim stays closed forever.
UPDATE installation_state
SET initialized_at = now()
WHERE id = 1 AND initialized_at IS NULL AND EXISTS (SELECT 1 FROM businesses);

ALTER TABLE businesses ADD COLUMN IF NOT EXISTS time_zone text NOT NULL DEFAULT 'UTC';
ALTER TABLE businesses ADD COLUMN IF NOT EXISTS voice_mode text NOT NULL DEFAULT 'disabled';
ALTER TABLE businesses ADD COLUMN IF NOT EXISTS voice_forwarding_e164 text;
ALTER TABLE businesses ADD COLUMN IF NOT EXISTS voice_ring_timeout_seconds integer NOT NULL DEFAULT 20;
ALTER TABLE businesses ADD COLUMN IF NOT EXISTS business_hours jsonb;
ALTER TABLE businesses ADD COLUMN IF NOT EXISTS after_hours_behavior text NOT NULL DEFAULT 'voicemail';
ALTER TABLE businesses ADD COLUMN IF NOT EXISTS voicemail_greeting_url text;

ALTER TABLE business_membership_invites ADD COLUMN IF NOT EXISTS token_hash text;
ALTER TABLE business_membership_invites ADD COLUMN IF NOT EXISTS expires_at timestamptz;
ALTER TABLE business_membership_invites ADD COLUMN IF NOT EXISTS revoked_at timestamptz;
CREATE UNIQUE INDEX IF NOT EXISTS business_membership_invites_token_hash_uidx
  ON business_membership_invites (token_hash) WHERE token_hash IS NOT NULL;

ALTER TABLE conversations ADD COLUMN IF NOT EXISTS assigned_to_user_id text;
ALTER TABLE conversations ADD COLUMN IF NOT EXISTS assigned_to_name text;
ALTER TABLE conversations ADD COLUMN IF NOT EXISTS status text NOT NULL DEFAULT 'open';
ALTER TABLE conversations ADD COLUMN IF NOT EXISTS pinned_at timestamptz;
ALTER TABLE conversations ADD COLUMN IF NOT EXISTS priority text NOT NULL DEFAULT 'normal';
CREATE INDEX IF NOT EXISTS conversations_business_status_idx
  ON conversations (business_id, status, last_message_at DESC);

CREATE TABLE IF NOT EXISTS conversation_notes (
  id uuid PRIMARY KEY,
  business_id uuid NOT NULL REFERENCES businesses (id),
  conversation_id uuid NOT NULL REFERENCES conversations (id) ON DELETE CASCADE,
  author_user_id text NOT NULL,
  author_name text NOT NULL,
  body text NOT NULL,
  mentions jsonb,
  created_at timestamptz NOT NULL
);
CREATE INDEX IF NOT EXISTS conversation_notes_conversation_idx
  ON conversation_notes (conversation_id, created_at);

CREATE TABLE IF NOT EXISTS saved_replies (
  id uuid PRIMARY KEY,
  business_id uuid NOT NULL REFERENCES businesses (id),
  user_id text,
  title text NOT NULL,
  body text NOT NULL,
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL
);
CREATE INDEX IF NOT EXISTS saved_replies_business_idx ON saved_replies (business_id, created_at);

CREATE TABLE IF NOT EXISTS scheduled_messages (
  id uuid PRIMARY KEY,
  business_id uuid NOT NULL REFERENCES businesses (id),
  conversation_id uuid NOT NULL REFERENCES conversations (id) ON DELETE CASCADE,
  created_by_user_id text NOT NULL,
  created_by_name text NOT NULL,
  body text NOT NULL,
  attachment_ids jsonb,
  scheduled_for timestamptz NOT NULL,
  status text NOT NULL DEFAULT 'pending',
  client_request_id text NOT NULL,
  message_id uuid,
  attempts integer NOT NULL DEFAULT 0,
  last_error text,
  claimed_at timestamptz,
  sent_at timestamptz,
  cancelled_at timestamptz,
  cancelled_by_user_id text,
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS scheduled_messages_client_request_uidx
  ON scheduled_messages (client_request_id);
CREATE INDEX IF NOT EXISTS scheduled_messages_due_idx
  ON scheduled_messages (status, scheduled_for);

CREATE TABLE IF NOT EXISTS contacts (
  id uuid PRIMARY KEY,
  business_id uuid NOT NULL REFERENCES businesses (id),
  phone_e164 text NOT NULL,
  display_name text,
  email text,
  company text,
  tags jsonb,
  notes text,
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS contacts_business_phone_uidx
  ON contacts (business_id, phone_e164);
CREATE INDEX IF NOT EXISTS contacts_business_name_idx ON contacts (business_id, display_name);

CREATE TABLE IF NOT EXISTS voicemails (
  id uuid PRIMARY KEY,
  business_id uuid NOT NULL REFERENCES businesses (id),
  business_phone_number_id uuid REFERENCES business_phone_numbers (id),
  conversation_id uuid REFERENCES conversations (id) ON DELETE SET NULL,
  from_e164 text NOT NULL,
  to_e164 text,
  twilio_call_sid text,
  recording_sid text,
  duration_seconds integer,
  status text NOT NULL DEFAULT 'new',
  listened_at timestamptz,
  listened_by_user_id text,
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS voicemails_recording_sid_uidx
  ON voicemails (recording_sid) WHERE recording_sid IS NOT NULL;
CREATE INDEX IF NOT EXISTS voicemails_business_created_idx
  ON voicemails (business_id, created_at DESC);
