-- Per-workspace accent colour (Settings → Appearance, chosen at setup).
-- Additive only: existing workspaces keep the default brand green.
ALTER TABLE businesses ADD COLUMN IF NOT EXISTS accent_color text NOT NULL DEFAULT '#0e7c5b';
--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'businesses_accent_color_hex'
  ) THEN
    ALTER TABLE businesses ADD CONSTRAINT businesses_accent_color_hex
      CHECK (accent_color ~ '^#[0-9a-fA-F]{6}$');
  END IF;
END $$;
