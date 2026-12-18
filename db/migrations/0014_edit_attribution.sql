-- Operator attribution for edits: who last changed a saved reply or a
-- scheduled message. Creator attribution (created_by_*) is never overwritten.

ALTER TABLE "saved_replies" ADD COLUMN IF NOT EXISTS "updated_by_user_id" text;
ALTER TABLE "scheduled_messages" ADD COLUMN IF NOT EXISTS "updated_by_user_id" text;
