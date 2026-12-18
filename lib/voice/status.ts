import { and, eq, isNull, inArray, sql } from "drizzle-orm";
import { calls } from "@/db/schema";
import { getDb } from "@/lib/db";
import { logInfo, logWarn } from "@/lib/logging";
import type { TwilioFormParams } from "@/lib/twilio/validate";
import { getCallByParentSid } from "@/lib/voice/queries";
import { TERMINAL_VOICE_STATUSES, VOICE_STATUS_RANK, type VoiceCallStatus } from "@/lib/voice/types";

function rankOf(status: string): number {
  return VOICE_STATUS_RANK[status as VoiceCallStatus] ?? -1;
}

function asStatus(value: string | undefined): VoiceCallStatus | null {
  if (!value) return null;
  const normalized = value.trim().toLowerCase();
  if (normalized in VOICE_STATUS_RANK) return normalized as VoiceCallStatus;
  // Dial action statuses use the same vocabulary, except "answered".
  if (normalized === "answered") return "in-progress";
  // REST-created cellular legs report "queued" before ringing; treat it as
  // dialing so the app shows progress. Browser Client legs never send this.
  if (normalized === "queued") return "dialing";
  return null;
}

function asSeconds(value: string | undefined): number | null {
  if (value == null || value === "") return null;
  const parsed = Number.parseInt(value, 10);
  if (!Number.isFinite(parsed) || parsed < 0 || parsed > 24 * 60 * 60) return null;
  return parsed;
}

/**
 * Apply a TwiML App StatusCallback or <Dial> action callback to the matching
 * call row. Idempotent and monotonic: duplicates and out-of-order deliveries
 * never regress the stored state.
 */
export async function applyVoiceStatusCallback(params: TwilioFormParams): Promise<{ applied: boolean }> {
  const parentSid = params.CallSid;
  if (!parentSid) {
    logWarn("voice.status.missing_sid", {});
    return { applied: false };
  }
  const row = await getCallByParentSid(parentSid);
  if (!row) {
    // Unknown leg (e.g. stray retry after a row was cleaned up): acknowledge
    // so Twilio stops retrying, but change nothing.
    logWarn("voice.status.unknown_sid", {});
    return { applied: false };
  }

  const callStatus = asStatus(params.CallStatus);
  const dialStatus = asStatus(params.DialCallStatus);
  const next = dialStatus && TERMINAL_VOICE_STATUSES.has(dialStatus) ? dialStatus : (callStatus ?? dialStatus);
  if (!next) {
    logWarn("voice.status.unknown_status", { callId: row.id });
    return { applied: false };
  }
  if (TERMINAL_VOICE_STATUSES.has(row.status)) {
    if (params.DialCallSid && !row.twilioChildSid) {
      const db = await getDb();
      await db.update(calls).set({ twilioChildSid: params.DialCallSid, updatedAt: new Date() }).where(and(eq(calls.id, row.id), isNull(calls.twilioChildSid)));
      return { applied: true };
    }
    return { applied: false };
  }
  if (rankOf(next) < rankOf(row.status)) {
    return { applied: false };
  }

  const now = new Date();
  const duration = asSeconds(params.DialCallDuration) ?? asSeconds(params.CallDuration);
  const patch: Partial<typeof row> = { status: next, updatedAt: now };
  if (next === row.status && row.startedAt && (!params.DialCallSid || row.twilioChildSid)
    && (duration == null || duration === row.durationSeconds)
    && (next !== "in-progress" || row.answeredAt)) return { applied: false };
  if (params.DialCallSid && !row.twilioChildSid) patch.twilioChildSid = params.DialCallSid;
  if (!row.startedAt) patch.startedAt = now;
  if (next === "in-progress" && !row.answeredAt) patch.answeredAt = now;
  if (TERMINAL_VOICE_STATUSES.has(next)) {
    patch.endedAt = row.endedAt ?? now;
    if (duration != null) patch.durationSeconds = duration;
    if (next === "failed" || next === "busy" || next === "no-answer" || next === "canceled") {
      patch.errorCode = params.ErrorCode ?? params.DialCallStatus ?? null;
    }
  } else if (duration != null && next === "in-progress") {
    patch.durationSeconds = duration;
  }

  const db = await getDb();
  const changed = await db.update(calls).set({ ...patch,
    ...(patch.startedAt ? { startedAt: sql`coalesce(${calls.startedAt}, ${now.toISOString()}::timestamptz)` } : {}),
    ...(patch.answeredAt ? { answeredAt: sql`coalesce(${calls.answeredAt}, ${now.toISOString()}::timestamptz)` } : {}),
  }).where(and(eq(calls.id, row.id), inArray(calls.status,
    Object.keys(VOICE_STATUS_RANK).filter((value) => !TERMINAL_VOICE_STATUSES.has(value) && rankOf(value) <= rankOf(next)))))
    .returning({ id: calls.id });
  if (!changed.length) return { applied: false };
  logInfo("voice.status.applied", { callId: row.id, status: next });
  return { applied: true };
}
