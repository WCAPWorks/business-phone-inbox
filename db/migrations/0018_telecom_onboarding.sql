-- Additive v1.2.0 schema: encrypted runtime telecom config, safe provisioning
-- snapshots, worker heartbeats, resumable onboarding state, scheduled-message
-- account pinning, and measured unread/inbox indexes.
-- Backward compatible with v1.1.2: no destructive changes, no forced re-onboarding.

CREATE TABLE IF NOT EXISTS installation_telecom_config (
  id integer PRIMARY KEY CHECK (id = 1),
  account_sid text,
  account_friendly_name text,
  account_type text,
  account_status text,
  encrypted_auth_token text,
  api_key_sid text,
  encrypted_api_key_secret text,
  voice_api_key_sid text,
  encrypted_voice_api_key_secret text,
  voice_twiml_app_sid text,
  voice_preflight_twiml_app_sid text,
  messaging_service_sid text,
  live_send_enabled boolean NOT NULL DEFAULT false,
  voice_enabled boolean NOT NULL DEFAULT false,
  allow_new_outbound boolean NOT NULL DEFAULT false,
  allow_live_sms_campaigns boolean NOT NULL DEFAULT false,
  managed_resources jsonb,
  key_version integer NOT NULL DEFAULT 1,
  last_verified_at timestamptz,
  last_verification_result jsonb,
  updated_by_user_id text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
--> statement-breakpoint

CREATE TABLE IF NOT EXISTS telecom_provisioning_snapshots (
  id uuid PRIMARY KEY,
  business_id uuid NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  business_phone_number_id uuid REFERENCES business_phone_numbers(id) ON DELETE SET NULL,
  phone_e164 text NOT NULL,
  twilio_phone_number_sid text NOT NULL,
  account_sid text NOT NULL,
  plan_hash text NOT NULL,
  status text NOT NULL DEFAULT 'planned',
  requested_capabilities jsonb NOT NULL,
  previous_routing jsonb NOT NULL,
  applied_routing jsonb,
  created_resources jsonb,
  steps_log jsonb NOT NULL DEFAULT '[]'::jsonb,
  error_summary text,
  actor_user_id text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
--> statement-breakpoint

CREATE INDEX IF NOT EXISTS telecom_snapshots_business_created_idx
  ON telecom_provisioning_snapshots (business_id, created_at DESC);
--> statement-breakpoint

CREATE INDEX IF NOT EXISTS telecom_snapshots_phone_status_idx
  ON telecom_provisioning_snapshots (twilio_phone_number_sid, status);
--> statement-breakpoint

CREATE TABLE IF NOT EXISTS worker_heartbeats (
  worker_name text PRIMARY KEY,
  last_seen_at timestamptz NOT NULL,
  last_processed integer NOT NULL DEFAULT 0,
  last_error text,
  updated_at timestamptz NOT NULL DEFAULT now()
);
--> statement-breakpoint

ALTER TABLE installation_state ADD COLUMN IF NOT EXISTS onboarding_step text;
--> statement-breakpoint

ALTER TABLE installation_state ADD COLUMN IF NOT EXISTS onboarding_state jsonb;
--> statement-breakpoint

ALTER TABLE scheduled_messages ADD COLUMN IF NOT EXISTS account_sid text;
--> statement-breakpoint

-- Covering index for unread joins in inbox & global unread counts.
CREATE INDEX IF NOT EXISTS conversation_reads_user_conv_read_idx
  ON conversation_reads (user_id, conversation_id, last_read_at);
--> statement-breakpoint

-- Supports filtered inbox views (status + recency) without scanning unrelated rows.
CREATE INDEX IF NOT EXISTS conversations_business_status_idx
  ON conversations (business_id, status, last_message_at DESC);
