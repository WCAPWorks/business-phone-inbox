CREATE TABLE IF NOT EXISTS attachments (
 id uuid PRIMARY KEY,
 conversation_id uuid NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
 user_id text NOT NULL,
 content_type text NOT NULL,
 data text NOT NULL,
 created_at timestamptz NOT NULL
);
CREATE INDEX IF NOT EXISTS attachments_conversation_idx ON attachments(conversation_id);
ALTER TABLE attachments ENABLE ROW LEVEL SECURITY;
CREATE INDEX IF NOT EXISTS attachments_user_created_idx ON attachments(user_id, created_at);
