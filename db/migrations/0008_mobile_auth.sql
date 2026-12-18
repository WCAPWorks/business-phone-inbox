CREATE TABLE IF NOT EXISTS mobile_auth_codes (
  code_hash text PRIMARY KEY,
  user_id text NOT NULL,
  email text NOT NULL,
  name text NOT NULL,
  code_challenge text NOT NULL,
  expires_at timestamptz NOT NULL,
  consumed_at timestamptz,
  created_at timestamptz NOT NULL
);
CREATE INDEX IF NOT EXISTS mobile_auth_codes_expires_idx ON mobile_auth_codes (expires_at);

CREATE TABLE IF NOT EXISTS mobile_sessions (
  id uuid PRIMARY KEY,
  user_id text NOT NULL,
  email text NOT NULL,
  name text NOT NULL,
  access_hash text NOT NULL UNIQUE,
  refresh_hash text NOT NULL UNIQUE,
  access_expires_at timestamptz NOT NULL,
  refresh_expires_at timestamptz NOT NULL,
  revoked_at timestamptz,
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL
);
CREATE INDEX IF NOT EXISTS mobile_sessions_user_idx ON mobile_sessions (user_id);

CREATE TABLE IF NOT EXISTS mobile_fallback_claims (
  native_call_id uuid PRIMARY KEY REFERENCES calls(id),
  cellular_client_call_id uuid NOT NULL,
  user_id text NOT NULL,
  created_at timestamptz NOT NULL
);
