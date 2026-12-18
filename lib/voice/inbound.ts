import { and, asc, eq } from "drizzle-orm";
import twilio from "twilio";
import { businessMemberships, calls, conversations } from "@/db/schema";
import { resolveInboundBusinessByPhone } from "@/lib/business/access";
import { getWorkspaceSettings, normalizeVoiceMode } from "@/lib/business/settings";
import { upsertContactByPhone } from "@/lib/contacts/service";
import { EMPTY_TWIML } from "@/lib/constants";
import { newId } from "@/lib/crypto";
import { getDb } from "@/lib/db";
import { getEnv, isVoiceEnabled } from "@/lib/env";
import { logInfo, logWarn } from "@/lib/logging";
import { normalizeToE164, destinationRejection, phonesMatch } from "@/lib/phone";
import { webhookUrl } from "@/lib/twilio/validate";
import { getConversationByPhone } from "@/lib/voice/queries";
import { voiceIdentityForUser } from "@/lib/voice/token";

export function voiceInboundStatusCallbackUrl() {
  return webhookUrl("/api/twilio/voice-status");
}

export function voicemailStatusCallbackUrl() {
  return webhookUrl("/api/twilio/voicemail-status");
}

const WEEKDAY_KEYS: Record<string, string> = {
  Sun: "sun", Mon: "mon", Tue: "tue", Wed: "wed", Thu: "thu", Fri: "fri", Sat: "sat",
};

/** True when the business has no schedule, or local time is inside today's window. */
export function isWithinBusinessHours(input: {
  businessHours: Record<string, [string, string] | null> | null;
  timeZone: string;
  now?: Date;
}): boolean {
  if (!input.businessHours) return true;
  const now = input.now ?? new Date();
  let weekday = "";
  let hour = 0;
  let minute = 0;
  try {
    const parts = new Intl.DateTimeFormat("en-US", {
      timeZone: input.timeZone,
      weekday: "short",
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
    }).formatToParts(now);
    for (const part of parts) {
      if (part.type === "weekday") weekday = part.value;
      if (part.type === "hour") hour = Number(part.value) % 24;
      if (part.type === "minute") minute = Number(part.value);
    }
  } catch {
    return true;
  }
  const key = WEEKDAY_KEYS[weekday] ?? "mon";
  const window = input.businessHours[key];
  if (!window) return false;
  const toMinutes = (hhmm: string) => {
    const [h, m] = hhmm.split(":").map(Number);
    return (h ?? 0) * 60 + (m ?? 0);
  };
  const current = hour * 60 + minute;
  return current >= toMinutes(window[0]) && current < toMinutes(window[1]);
}

async function findOrCreateConversation(businessId: string, fromE164: string) {
  const existing = await getConversationByPhone(businessId, fromE164);
  if (existing) return existing;
  const db = await getDb();
  const now = new Date();
  const inserted = await db.insert(conversations).values({
    id: newId(),
    businessId,
    remotePhoneE164: fromE164,
    createdAt: now,
    updatedAt: now,
  }).onConflictDoNothing().returning();
  if (inserted[0]) return inserted[0];
  return getConversationByPhone(businessId, fromE164);
}

function appendVoicemail(response: InstanceType<typeof twilio.twiml.VoiceResponse>, greetingUrl: string | null) {
  if (greetingUrl) {
    response.play(greetingUrl);
  } else {
    response.say("Please leave a message after the tone. Press pound when finished.");
  }
  response.record({
    action: voicemailStatusCallbackUrl(),
    method: "POST",
    timeout: 120,
    maxLength: 180,
    playBeep: true,
    recordingStatusCallback: voicemailStatusCallbackUrl(),
    recordingStatusCallbackMethod: "POST",
    transcribe: false,
  });
}

/**
 * Build TwiML for an inbound PSTN call to a business number.
 *
 * Mode safeguards (the reason this is safe to share an installer with an
 * external receptionist):
 * - "external_receptionist": returns empty TwiML and dials nothing. This app
 *   must never be pointed at such a number's Voice URL; the external system
 *   keeps answering in Twilio Console. Nothing here can change that routing:
 *   this codebase never calls the IncomingPhoneNumber API (see voice-guard).
 * - "disabled" / voice kill-switch off: empty TwiML (fail safe).
 * - "in_app": ring member browsers simultaneously (first answer wins, which
 *   is Twilio Dial semantics), then the optional verified forwarding number,
 *   then voicemail recording. After hours follows the workspace policy.
 */
export async function buildInboundTwiml(input: { fromE164: string; toE164: string; callSid: string }): Promise<string> {
  const toE164 = normalizeToE164(input.toE164) ?? input.toE164;
  const fromE164 = normalizeToE164(input.fromE164) ?? input.fromE164;

  let resolved: Awaited<ReturnType<typeof resolveInboundBusinessByPhone>>;
  try {
    resolved = await resolveInboundBusinessByPhone(toE164);
  } catch {
    logWarn("voice.inbound.unknown_number", {});
    return EMPTY_TWIML;
  }
  const settings = await getWorkspaceSettings(resolved.business.id);
  const mode = normalizeVoiceMode(settings.voiceMode);

  if (mode === "external_receptionist") {
    logWarn("voice.inbound.external_mode", { businessId: resolved.business.id });
    return EMPTY_TWIML;
  }
  if (mode !== "in_app" || !isVoiceEnabled()) {
    logWarn("voice.inbound.disabled", { businessId: resolved.business.id });
    return EMPTY_TWIML;
  }

  const open = isWithinBusinessHours({ businessHours: settings.businessHours, timeZone: settings.timeZone });
  if (!open && settings.afterHoursBehavior === "external_receptionist") {
    logInfo("voice.inbound.after_hours_external", { businessId: resolved.business.id });
    return EMPTY_TWIML;
  }

  const conversation = await findOrCreateConversation(resolved.business.id, fromE164);
  if (!conversation) return EMPTY_TWIML;
  void upsertContactByPhone({ businessId: resolved.business.id, phoneE164: fromE164 }).catch(() => undefined);

  const db = await getDb();
  const now = new Date();
  const inserted = await db.insert(calls).values({
    id: newId(),
    businessId: resolved.business.id,
    businessPhoneNumberId: resolved.phone.id,
    callerIdE164: toE164,
    conversationId: conversation.id,
    clientCallId: input.callSid,
    twilioParentSid: input.callSid,
    remotePhoneE164: fromE164,
    direction: "inbound",
    kind: "human",
    mode: "browser",
    status: "ringing",
    startedAt: now,
    createdAt: now,
    updatedAt: now,
  }).onConflictDoNothing().returning({ id: calls.id });
  if (!inserted[0]) {
    // Duplicate webhook delivery for the same CallSid: answer empty instead
    // of ringing everyone twice.
    logWarn("voice.inbound.duplicate", { businessId: resolved.business.id });
    return EMPTY_TWIML;
  }

  const response = new twilio.twiml.VoiceResponse();
  const ringTimeout = Math.min(60, Math.max(5, settings.voiceRingTimeoutSeconds));

  if (open) {
    const members = await db.select({ userId: businessMemberships.userId }).from(businessMemberships)
      .where(and(eq(businessMemberships.businessId, resolved.business.id), eq(businessMemberships.status, "active")))
      .orderBy(asc(businessMemberships.createdAt), asc(businessMemberships.id)).limit(10);
    const identities = members.map((m) => voiceIdentityForUser(m.userId));
    if (identities.length > 0) {
      const dial = response.dial({
        callerId: toE164,
        timeout: ringTimeout,
        timeLimit: getEnv().VOICE_MAX_DURATION_SECONDS,
        action: voiceInboundStatusCallbackUrl() + "?stage=browser",
        method: "POST",
      });
      for (const identity of identities) dial.client(identity);
      return response.toString();
    }
  }
  return fallbackTwiml(toE164, fromE164, settings, open || settings.afterHoursBehavior === "forwarding");
}

// A Dial action takes over execution. Later verbs in the initial response
// would never run. Only a signed, unanswered browser leg can add a forward.
function fallbackTwiml(line: string, caller: string, settings: Awaited<ReturnType<typeof getWorkspaceSettings>>, allowForward: boolean) {
  const response = new twilio.twiml.VoiceResponse();
  const target = settings.voiceForwardingE164;
  if (allowForward && target && !phonesMatch(target, line) && !phonesMatch(target, caller) && !destinationRejection(target)) {
    response.dial({
      callerId: line, timeout: 20, timeLimit: getEnv().VOICE_MAX_DURATION_SECONDS,
      action: voiceInboundStatusCallbackUrl() + "?stage=forward", method: "POST",
    }).number(target);
    return response.toString();
  }
  appendVoicemail(response, settings.voicemailGreetingUrl);
  return response.toString();
}

export async function inboundFallback(sid: string, stage: string, status: string) {
  if (!sid || !isVoiceEnabled() || !["browser", "forward"].includes(stage) ||
      !["busy", "failed", "no-answer"].includes(status)) return EMPTY_TWIML;
  const db = await getDb();
  const [row] = await db.select().from(calls)
    .where(and(eq(calls.twilioParentSid, sid), eq(calls.direction, "inbound"))).limit(1);
  if (!row?.callerIdE164 || row.status !== "ringing") return EMPTY_TWIML;
  const settings = await getWorkspaceSettings(row.businessId);
  if (normalizeVoiceMode(settings.voiceMode) !== "in_app") return EMPTY_TWIML;
  return fallbackTwiml(row.callerIdE164, row.remotePhoneE164, settings, stage === "browser");
}
