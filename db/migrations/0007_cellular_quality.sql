ALTER TABLE calls ADD COLUMN IF NOT EXISTS cellular_bridge_mode text;
ALTER TABLE calls ADD COLUMN IF NOT EXISTS conference_name text;
ALTER TABLE calls ADD COLUMN IF NOT EXISTS conference_sid text;
ALTER TABLE calls ADD COLUMN IF NOT EXISTS customer_dial_requested_at timestamptz;
ALTER TABLE calls ADD COLUMN IF NOT EXISTS cellular_quality jsonb;

CREATE UNIQUE INDEX IF NOT EXISTS calls_twilio_child_sid_uidx ON calls (twilio_child_sid);
CREATE UNIQUE INDEX IF NOT EXISTS calls_conference_name_uidx ON calls (conference_name);
