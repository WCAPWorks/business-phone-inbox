ALTER TABLE calls ADD COLUMN IF NOT EXISTS mode text NOT NULL DEFAULT 'browser';
ALTER TABLE calls ADD COLUMN IF NOT EXISTS quality_summary jsonb;

CREATE INDEX IF NOT EXISTS calls_mode_idx
  ON calls (mode);
