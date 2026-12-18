CREATE TABLE IF NOT EXISTS conversations (
  id uuid PRIMARY KEY,
  remote_phone_e164 text NOT NULL,
  display_name text,
  last_message_preview text,
  last_message_direction text,
  last_message_at timestamptz,
  opted_out_at timestamptz,
  opt_out_type text,
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL
);

CREATE UNIQUE INDEX IF NOT EXISTS conversations_remote_phone_e164_uidx
  ON conversations (remote_phone_e164);
CREATE INDEX IF NOT EXISTS conversations_last_message_at_idx
  ON conversations (last_message_at DESC NULLS LAST);
CREATE INDEX IF NOT EXISTS conversations_display_name_idx
  ON conversations (display_name);

CREATE TABLE IF NOT EXISTS messages (
  id uuid PRIMARY KEY,
  conversation_id uuid NOT NULL REFERENCES conversations(id),
  direction text NOT NULL,
  body text NOT NULL,
  twilio_sid text,
  client_request_id text,
  provider_status text NOT NULL,
  num_segments integer,
  error_code text,
  error_message text,
  sent_by_user_id text,
  sent_by_name text,
  num_media integer NOT NULL DEFAULT 0,
  media jsonb,
  created_at timestamptz NOT NULL,
  provider_created_at timestamptz,
  sent_at timestamptz,
  delivered_at timestamptz
);

CREATE UNIQUE INDEX IF NOT EXISTS messages_twilio_sid_uidx
  ON messages (twilio_sid);
CREATE UNIQUE INDEX IF NOT EXISTS messages_client_request_id_uidx
  ON messages (client_request_id);
CREATE INDEX IF NOT EXISTS messages_conversation_created_idx
  ON messages (conversation_id, created_at);
CREATE INDEX IF NOT EXISTS messages_provider_status_idx
  ON messages (provider_status);

CREATE TABLE IF NOT EXISTS conversation_reads (
  user_id text NOT NULL,
  conversation_id uuid NOT NULL REFERENCES conversations(id),
  last_read_at timestamptz NOT NULL,
  last_read_message_id uuid,
  PRIMARY KEY (user_id, conversation_id)
);

CREATE TABLE IF NOT EXISTS push_subscriptions (
  id uuid PRIMARY KEY,
  user_id text NOT NULL,
  endpoint text NOT NULL,
  p256dh text NOT NULL,
  auth text NOT NULL,
  user_agent text,
  created_at timestamptz NOT NULL,
  last_seen_at timestamptz NOT NULL
);

CREATE UNIQUE INDEX IF NOT EXISTS push_subscriptions_endpoint_uidx
  ON push_subscriptions (endpoint);
CREATE INDEX IF NOT EXISTS push_subscriptions_user_id_idx
  ON push_subscriptions (user_id);

CREATE TABLE IF NOT EXISTS send_requests (
  id uuid PRIMARY KEY,
  client_request_id text NOT NULL,
  user_id text NOT NULL,
  conversation_id uuid NOT NULL REFERENCES conversations(id),
  destination_e164 text NOT NULL,
  body text NOT NULL,
  body_hash text NOT NULL,
  state text NOT NULL,
  twilio_sid text,
  error_code text,
  error_message text,
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL,
  provider_attempted_at timestamptz
);

CREATE UNIQUE INDEX IF NOT EXISTS send_requests_client_request_id_uidx
  ON send_requests (client_request_id);
CREATE UNIQUE INDEX IF NOT EXISTS send_requests_twilio_sid_uidx
  ON send_requests (twilio_sid);
CREATE INDEX IF NOT EXISTS send_requests_conversation_idx
  ON send_requests (conversation_id);
CREATE INDEX IF NOT EXISTS send_requests_state_idx
  ON send_requests (state);

CREATE TABLE IF NOT EXISTS audit_events (
  id uuid PRIMARY KEY,
  user_id text,
  action text NOT NULL,
  target_type text,
  target_id text,
  outcome text NOT NULL,
  created_at timestamptz NOT NULL
);

CREATE INDEX IF NOT EXISTS audit_events_created_at_idx
  ON audit_events (created_at);

CREATE TABLE IF NOT EXISTS rate_limit_events (
  id uuid PRIMARY KEY,
  user_id text NOT NULL,
  conversation_id uuid,
  kind text NOT NULL,
  created_at timestamptz NOT NULL
);

CREATE INDEX IF NOT EXISTS rate_limit_events_user_created_idx
  ON rate_limit_events (user_id, created_at);
CREATE INDEX IF NOT EXISTS rate_limit_events_created_idx
  ON rate_limit_events (created_at);
