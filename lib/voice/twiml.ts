import { and, eq, isNull } from "drizzle-orm";
import twilio from "twilio";
import { calls } from "@/db/schema";
import { getDb } from "@/lib/db";
import { logWarn } from "@/lib/logging";
import { getEnv } from "@/lib/env";
import { destinationRejection, normalizeToE164, phonesMatch } from "@/lib/phone";
import { webhookUrl } from "@/lib/twilio/validate";
import { getCallByClientId } from "@/lib/voice/queries";
import { TERMINAL_VOICE_STATUSES } from "@/lib/voice/types";

export function outboundStatusCallbackUrl() {
  return webhookUrl("/api/twilio/voice-status");
}

/**
 * Ringback Twilio plays to the Voice SDK caller while `<Dial>` runs.
 *
 * Twilio warning 13220 drops any `ringTone` outside its accepted list, and
 * that list does not include `ca`. Canada uses the North American cadence,
 * which Twilio publishes as `us` (440 Hz + 480 Hz, 2 seconds on, 4 seconds
 * off). The tone follows real dial progress and stops when `answerOnBridge`
 * connects the destination. A local ringtone file is not used.
 */
export const OUTBOUND_RINGBACK_TONE = "us" as const;

/**
 * TwiML for an operator-placed call: bridge the Voice SDK leg to the customer
 * over PSTN, presenting the business number as caller ID.
 */
export function buildOutboundDialTwiml(input: { toE164: string; callerId: string }): string {
  const response = new twilio.twiml.VoiceResponse();
  const dial = response.dial({
    callerId: input.callerId,
    action: outboundStatusCallbackUrl(),
    method: "POST",
    timeout: 30,
    timeLimit: getEnv().VOICE_MAX_DURATION_SECONDS,
    answerOnBridge: true,
    ringTone: OUTBOUND_RINGBACK_TONE,
  });
  dial.number(input.toE164);
  return response.toString();
}

export function buildRejectTwiml(): string {
  const response = new twilio.twiml.VoiceResponse();
  response.reject();
  return response.toString();
}

export type ClaimDialResult =
  | { ok: true; callId: string; toE164: string; callerId: string }
  | { ok: false; reason: "unknown_call" | "destination_mismatch" | "already_dialed" | "no_caller_id" };

/**
 * Atomically bind the Twilio parent leg to a claimed call row. Only the row's
 * own conversation number may be dialed; anything else is refused so a leaked
 * token can never become a free long-distance API.
 */
export async function claimDialForCall(input: {
  clientCallId: string;
  parentSid: string;
  to: string;
}): Promise<ClaimDialResult> {
  const row = await getCallByClientId(input.clientCallId);
  if (!row) {
    logWarn("voice.outbound.unknown_call", {});
    return { ok: false, reason: "unknown_call" };
  }
  if (TERMINAL_VOICE_STATUSES.has(row.status)) {
    return { ok: false, reason: "already_dialed" };
  }
  const toE164 = normalizeToE164(input.to);
  if (!toE164 || destinationRejection(toE164) || (!phonesMatch(toE164, row.remotePhoneE164) && toE164 !== row.remotePhoneE164)) {
    logWarn("voice.outbound.destination_mismatch", { callId: row.id });
    return { ok: false, reason: "destination_mismatch" };
  }
  if (!row.callerIdE164) {
    logWarn("voice.outbound.no_caller_id", { callId: row.id });
    return { ok: false, reason: "no_caller_id" };
  }
  if (row.twilioParentSid) {
    logWarn("voice.outbound.already_dialed", { callId: row.id });
    return { ok: false, reason: "already_dialed" };
  }
  const db = await getDb();
  const now = new Date();
  const updated = await db
    .update(calls)
    .set({ twilioParentSid: input.parentSid, status: "dialing", startedAt: now, updatedAt: now })
    .where(and(eq(calls.id, row.id), isNull(calls.twilioParentSid), eq(calls.status, row.status)))
    .returning({ id: calls.id });
  if (!updated[0]) {
    logWarn("voice.outbound.dial_race", { callId: row.id });
    return { ok: false, reason: "already_dialed" };
  }
  return { ok: true, callId: row.id, toE164: row.remotePhoneE164, callerId: row.callerIdE164 };
}
