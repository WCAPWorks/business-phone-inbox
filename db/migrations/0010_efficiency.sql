-- Additive and compatible with old clients. No history rewrite or backfill.
ALTER TABLE conversations ADD COLUMN IF NOT EXISTS message_revision numeric(30,0) NOT NULL DEFAULT 0;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION obp_bump_message_revision() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    UPDATE conversations SET message_revision = message_revision + 1 WHERE id = OLD.conversation_id;
    RETURN OLD;
  END IF;
  IF TG_OP = 'UPDATE' AND NEW IS NOT DISTINCT FROM OLD THEN RETURN NEW; END IF;
  UPDATE conversations SET message_revision = message_revision + 1 WHERE id = NEW.conversation_id;
  IF TG_OP = 'UPDATE' AND OLD.conversation_id IS DISTINCT FROM NEW.conversation_id THEN
    UPDATE conversations SET message_revision = message_revision + 1 WHERE id = OLD.conversation_id;
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE OR REPLACE TRIGGER messages_revision AFTER INSERT OR UPDATE OR DELETE ON messages
FOR EACH ROW EXECUTE FUNCTION obp_bump_message_revision();
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS conversations_inbox_page_idx ON conversations (business_id, last_message_at DESC, updated_at DESC, id DESC);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS messages_thread_page_idx ON messages (conversation_id, created_at DESC, id DESC);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS business_membership_invites_email_idx ON business_membership_invites (email);
--> statement-breakpoint
-- Serialize only reservations of the same kind, across Vercel instances. The
-- VOLATILE function's count executes AFTER acquiring the transaction lock,
-- with a fresh READ COMMITTED snapshot (not a pre-lock CTE snapshot).
CREATE OR REPLACE FUNCTION obp_reserve_rate_limit(
  event_id uuid, actor text, conversation uuid, event_kind text,
  minute_limit integer, hour_limit integer, recipient_limit integer, day_limit integer
) RETURNS text LANGUAGE plpgsql VOLATILE AS $$
DECLARE
  user_minute bigint; user_hour bigint; recipient_minute bigint; global_day bigint;
  at_time timestamptz;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtext('obp-rate:' || event_kind));
  at_time := clock_timestamp();
  SELECT count(*) FILTER (WHERE user_id = actor AND created_at > at_time - interval '1 minute'),
    count(*) FILTER (WHERE user_id = actor AND created_at > at_time - interval '1 hour'),
    count(*) FILTER (WHERE conversation_id = conversation AND created_at > at_time - interval '1 minute'),
    count(*)
  INTO user_minute, user_hour, recipient_minute, global_day
  FROM rate_limit_events WHERE kind = event_kind AND created_at > at_time - interval '1 day';
  IF user_minute >= minute_limit THEN RETURN 'minute'; END IF;
  IF user_hour >= hour_limit THEN RETURN 'hour'; END IF;
  IF recipient_minute >= recipient_limit THEN RETURN 'recipient'; END IF;
  IF global_day >= day_limit THEN RETURN 'day'; END IF;
  INSERT INTO rate_limit_events(id, user_id, conversation_id, kind, created_at)
    VALUES(event_id, actor, conversation, event_kind, at_time);
  RETURN NULL;
END;
$$;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS rate_limit_events_kind_created_idx ON rate_limit_events (kind, created_at);
