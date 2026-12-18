-- SMS campaign system. Additive only; existing tables are untouched.
-- 0003_campaigns.sql

CREATE TABLE IF NOT EXISTS campaigns (
  id uuid PRIMARY KEY,
  name text NOT NULL,
  brand text NOT NULL DEFAULT 'My Business',
  campaign_type text NOT NULL DEFAULT 'outreach',
  status text NOT NULL DEFAULT 'draft',
  booking_url text,
  offer_expires_at timestamptz,
  timezone text NOT NULL DEFAULT 'UTC',
  created_by text,
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL,
  approved_by text,
  approved_at timestamptz,
  compliance_confirmed_by text,
  compliance_confirmed_at timestamptz,
  test_send_status text,
  test_send_at timestamptz,
  test_send_to text,
  test_send_sid text,
  sending_started_at timestamptz,
  completed_at timestamptz,
  manifest_hash text,
  manifest_frozen_at timestamptz,
  import_checksum text,
  import_filename text,
  source_row_count integer NOT NULL DEFAULT 0,
  CONSTRAINT campaigns_status_check CHECK (status IN ('draft','review','approved','sending','paused','completed','cancelled','failed'))
);
CREATE INDEX IF NOT EXISTS campaigns_status_idx ON campaigns (status);
CREATE INDEX IF NOT EXISTS campaigns_created_at_idx ON campaigns (created_at);

CREATE TABLE IF NOT EXISTS campaign_imports (
  id uuid PRIMARY KEY,
  campaign_id uuid NOT NULL REFERENCES campaigns(id),
  checksum text NOT NULL,
  filename text,
  row_count integer NOT NULL DEFAULT 0,
  accepted_count integer NOT NULL DEFAULT 0,
  review_count integer NOT NULL DEFAULT 0,
  excluded_count integer NOT NULL DEFAULT 0,
  duplicate_count integer NOT NULL DEFAULT 0,
  suppressed_count integer NOT NULL DEFAULT 0,
  invalid_count integer NOT NULL DEFAULT 0,
  issues jsonb,
  created_by text,
  created_at timestamptz NOT NULL
);
CREATE INDEX IF NOT EXISTS campaign_imports_campaign_idx ON campaign_imports (campaign_id);
CREATE UNIQUE INDEX IF NOT EXISTS campaign_imports_campaign_checksum_uidx ON campaign_imports (campaign_id, checksum);

CREATE TABLE IF NOT EXISTS campaign_recipients (
  id uuid PRIMARY KEY,
  campaign_id uuid NOT NULL REFERENCES campaigns(id),
  source text NOT NULL DEFAULT 'csv_import',
  source_customer_id text,
  original_first_name text,
  rendered_first_name text,
  original_phone text,
  phone_e164 text NOT NULL,
  last_visit_at timestamptz,
  cohort text NOT NULL,
  template_key text NOT NULL,
  consent_basis text,
  consent_reference_at timestamptz,
  eligibility text NOT NULL DEFAULT 'review',
  review_reason text,
  review_note text,
  rendered_body text,
  rendered_body_hash text,
  send_status text NOT NULL DEFAULT 'pending',
  twilio_sid text,
  twilio_error_code text,
  twilio_error_detail text,
  send_attempt_id text,
  claimed_at timestamptz,
  sent_at timestamptz,
  delivered_at timestamptz,
  failed_at timestamptz,
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL,
  CONSTRAINT campaign_recipients_eligibility_check CHECK (eligibility IN ('ready','review','excluded')),
  CONSTRAINT campaign_recipients_send_status_check CHECK (send_status IN ('pending','sending','sent','delivered','undelivered','failed','skipped_suppressed','cancelled','needs_reconciliation'))
);
CREATE UNIQUE INDEX IF NOT EXISTS campaign_recipients_campaign_phone_uidx ON campaign_recipients (campaign_id, phone_e164);
CREATE UNIQUE INDEX IF NOT EXISTS campaign_recipients_twilio_sid_uidx ON campaign_recipients (twilio_sid);
CREATE INDEX IF NOT EXISTS campaign_recipients_campaign_status_idx ON campaign_recipients (campaign_id, send_status);
CREATE INDEX IF NOT EXISTS campaign_recipients_campaign_eligibility_idx ON campaign_recipients (campaign_id, eligibility);
CREATE INDEX IF NOT EXISTS campaign_recipients_phone_idx ON campaign_recipients (phone_e164);

CREATE TABLE IF NOT EXISTS sms_suppressions (
  phone_e164 text PRIMARY KEY,
  suppressed boolean NOT NULL DEFAULT true,
  reason text,
  source text,
  twilio_sid text,
  updated_by text,
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL
);

CREATE TABLE IF NOT EXISTS suppression_events (
  id uuid PRIMARY KEY,
  phone_e164 text NOT NULL,
  event text NOT NULL,
  reason text,
  source text,
  twilio_sid text,
  created_by text,
  created_at timestamptz NOT NULL,
  CONSTRAINT suppression_events_event_check CHECK (event IN ('suppressed','unsuppressed'))
);
CREATE INDEX IF NOT EXISTS suppression_events_phone_idx ON suppression_events (phone_e164);
CREATE INDEX IF NOT EXISTS suppression_events_created_idx ON suppression_events (created_at);
