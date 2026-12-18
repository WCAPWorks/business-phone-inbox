CREATE TABLE IF NOT EXISTS calls (
  id uuid PRIMARY KEY,
  conversation_id uuid NOT NULL REFERENCES conversations(id),
  client_call_id text NOT NULL,
  twilio_parent_sid text,
  twilio_child_sid text,
  remote_phone_e164 text NOT NULL,
  direction text NOT NULL DEFAULT 'outbound',
  kind text NOT NULL DEFAULT 'human',
  status text NOT NULL DEFAULT 'initiated',
  started_at timestamptz,
  answered_at timestamptz,
  ended_at timestamptz,
  duration_seconds integer,
  initiated_by_user_id text,
  initiated_by_name text,
  error_code text,
  error_message text,
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL
);

CREATE UNIQUE INDEX IF NOT EXISTS calls_client_call_id_uidx
  ON calls (client_call_id);
CREATE UNIQUE INDEX IF NOT EXISTS calls_twilio_parent_sid_uidx
  ON calls (twilio_parent_sid);
CREATE INDEX IF NOT EXISTS calls_conversation_idx
  ON calls (conversation_id);
CREATE INDEX IF NOT EXISTS calls_status_idx
  ON calls (status);
CREATE INDEX IF NOT EXISTS calls_remote_phone_idx
  ON calls (remote_phone_e164);
