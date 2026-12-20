import { and, eq, isNull, ne } from "drizzle-orm";
import { randomBytes } from "node:crypto";
import twilio from "twilio";
import { calls } from "@/db/schema";
import { requireOperatorCallback, requireVoicePhone } from "@/lib/business/access";
import { newId } from "@/lib/crypto";
import { getDb } from "@/lib/db";
import { getEnv } from "@/lib/env";
import { getRuntimeTelecomConfig, isRuntimeVoiceConfigured } from "@/lib/twilio/runtime-config";
import { logInfo, logWarn } from "@/lib/logging";
import { getConversation } from "@/lib/messages/queries";
import { phonesMatch, destinationRejection } from "@/lib/phone";
import { assertVoiceRateLimit } from "@/lib/security/rate-limit";
import { getCallByClientId, getCallById } from "@/lib/voice/queries";
import { voiceIdentityForUser } from "@/lib/voice/token";
import { outboundStatusCallbackUrl } from "@/lib/voice/twiml";
import { TERMINAL_VOICE_STATUSES, type CancelCellularCallResult, type StartCellularCallCommand, type StartCellularCallResult } from "@/lib/voice/types";
import { webhookUrl, type TwilioFormParams } from "@/lib/twilio/validate";

/**
 * Cellular (callback) outbound calling.
 *
 * Flow: the app calls the operator's own cellphone via Twilio's REST Calls
 * resource with inline TwiML. When the operator answers, that TwiML dials the
 * customer, bridging the two PSTN legs. The customer always sees the business
 * number as caller ID; the operator's private number is only ever a REST `to`
 * target and never appears as any leg's caller ID.
 *
 * Direct uses the existing voice-status callback. Conference uses a separate
 * signed outbound-only callback. Neither path changes a phone number's
 * inbound Voice configuration (see voice-guard tests).
 */

export type CellularCallProvider = {
  createOperatorLeg(input: {
    to: string;
    from: string;
    twiml: string;
    statusCallback: string;
  }): Promise<{ sid: string }>;
  createCustomerLeg?(input: { to: string; from: string; twiml: string; statusCallback: string }): Promise<{ sid: string }>;
  completeCall(sid: string): Promise<void>;
};

let providerOverride: CellularCallProvider | null = null;

export function setCellularCallProviderForTests(provider: CellularCallProvider | null) {
  if (process.env.NODE_ENV === "production") {
    throw new Error("Cannot override cellular provider in production.");
  }
  providerOverride = provider;
}

async function twilioRestClient() {
  const config = await getRuntimeTelecomConfig();
  if (!config.accountSid || !config.authToken) {
    throw new Error("Twilio REST credentials are not configured.");
  }
  return twilio(config.accountSid, config.authToken);
}

const restProvider: CellularCallProvider = {
  async createOperatorLeg(input) {
    const client = await twilioRestClient();
    const call = await client.calls.create({
      timeLimit: getEnv().VOICE_MAX_DURATION_SECONDS,
      to: input.to,
      from: input.from,
      twiml: input.twiml,
      statusCallback: input.statusCallback,
      statusCallbackMethod: "POST",
      statusCallbackEvent: ["initiated", "ringing", "answered", "completed"],
      timeout: 30,
    });
    return { sid: call.sid };
  },
  async completeCall(sid) {
    const client = await twilioRestClient();
    await client.calls(sid).update({ status: "completed" });
  },
  async createCustomerLeg(input) {
    const client = await twilioRestClient();
    const call = await client.calls.create({
      timeLimit: getEnv().VOICE_MAX_DURATION_SECONDS,
      to: input.to, from: input.from, twiml: input.twiml,
      statusCallback: input.statusCallback, statusCallbackMethod: "POST",
      statusCallbackEvent: ["initiated", "ringing", "answered", "completed"], timeout: 30,
    });
    return { sid: call.sid };
  },
};

function getProvider(): CellularCallProvider {
  return providerOverride ?? restProvider;
}

/**
 * Inline TwiML for the operator leg: once the operator answers their cell,
 * dial the customer with the business number as caller ID. Same <Dial> shape
 * as the browser path so status handling stays identical.
 */
export function buildCellularBridgeTwiml(input: { toE164: string; callerId: string }): string {
  const response = new twilio.twiml.VoiceResponse();
  const dial = response.dial({
    callerId: input.callerId,
    action: outboundStatusCallbackUrl(),
    method: "POST",
    timeout: 30,
    timeLimit: getEnv().VOICE_MAX_DURATION_SECONDS,
    answerOnBridge: true,
  });
  dial.number(input.toE164);
  return response.toString();
}

export type CellularBridgeMode = "direct" | "conference-small" | "conference-medium";
export function conferenceCallbackUrl(callId: string, kind: "operator" | "customer" | "conference"): string {
  return `${webhookUrl("/api/twilio/cellular-status")}?id=${encodeURIComponent(callId)}&kind=${kind}`;
}
export function buildConferenceTwiml(input: { name: string; callId: string; buffer: "small" | "medium" }): string {
  const response = new twilio.twiml.VoiceResponse();
  const dial = response.dial({ timeLimit: getEnv().VOICE_MAX_DURATION_SECONDS });
  dial.conference({
    beep: "false", waitUrl: "", startConferenceOnEnter: true, endConferenceOnExit: true,
    jitterBufferSize: input.buffer, maxParticipants: 2, record: "do-not-record",
    statusCallback: conferenceCallbackUrl(input.callId, "conference"), statusCallbackMethod: "POST",
    statusCallbackEvent: ["start", "end", "join", "leave"],
  }, input.name);
  return response.toString();
}

function uuidLike(value: string) {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);
}

async function dialOperatorLeg(callId: string, callbackNumber: string, customerE164: string, callerId: string, bridgeMode: CellularBridgeMode, conferenceName: string | null): Promise<StartCellularCallResult> {
  const db = await getDb();
  let sid: string;
  try {
    const created = await getProvider().createOperatorLeg({
      to: callbackNumber,
      from: callerId,
      twiml: bridgeMode === "direct" ? buildCellularBridgeTwiml({ toE164: customerE164, callerId }) : buildConferenceTwiml({ name: conferenceName!, callId, buffer: bridgeMode === "conference-medium" ? "medium" : "small" }),
      statusCallback: bridgeMode === "direct" ? outboundStatusCallbackUrl() : conferenceCallbackUrl(callId, "operator"),
    });
    sid = created.sid;
  } catch (error) {
    const message = error instanceof Error ? error.message : "Call provider failed.";
    await db
      .update(calls)
      .set({ status: "failed", errorCode: "PROVIDER_ERROR", errorMessage: message.slice(0, 300), updatedAt: new Date() })
      .where(eq(calls.id, callId));
    logWarn("voice.cellular.provider_failed", { callId });
    return { ok: false, error: "Could not place the call. Try again.", code: "PROVIDER_ERROR", status: 502 };
  }
  const now = new Date();
  try {
    await db
      .update(calls)
      .set({ twilioParentSid: sid, status: "dialing", startedAt: now, updatedAt: now })
      .where(and(eq(calls.id, callId), isNull(calls.twilioParentSid), ne(calls.status, "canceled")));
  } catch (error) {
    await getProvider().completeCall(sid).catch(() => logWarn("voice.cellular.orphan_release_failed", { callId, sid }));
    throw error;
  }
  const current = await getCallById(callId);
  if (current?.status === "canceled") await getProvider().completeCall(sid).catch(() => logWarn("voice.cellular.cancel_race", { callId }));
  logInfo("voice.cellular.started", { callId, sid, bridgeMode });
  return { ok: true, callId, status: "dialing", replayed: false };
}

export async function startCellularCall(command: StartCellularCallCommand): Promise<StartCellularCallResult> {
  const env = getEnv();
  const config = await getRuntimeTelecomConfig();
  if (!uuidLike(command.clientCallId)) {
    return { ok: false, error: "Invalid client call id.", code: "BAD_CLIENT_CALL_ID", status: 400 };
  }
  if (!config.voiceEnabled) {
    return { ok: false, error: "Phone calling is turned off.", code: "VOICE_DISABLED", status: 403 };
  }
  if (!isRuntimeVoiceConfigured(config) || !config.accountSid || !config.authToken) {
    return { ok: false, error: "Phone calling isn't finished setting up yet.", code: "VOICE_NOT_CONFIGURED", status: 503 };
  }
  let callbackNumber: string;
  try {
    callbackNumber = await requireOperatorCallback(command.user.id);
  } catch (error) {
    logWarn("voice.cellular.no_callback", { identity: voiceIdentityForUser(command.user.id) });
    const status = (error as { status?: number }).status ?? 409;
    const code = (error as { code?: string }).code ?? "CELLULAR_NOT_CONFIGURED";
    return {
      ok: false,
      error: error instanceof Error ? error.message : "Cellular calling is not configured for this user.",
      code,
      status,
    };
  }
  let caller: { id: string; phoneE164: string };
  try {
    caller = await requireVoicePhone(command.businessId);
  } catch (error) {
    const status = (error as { status?: number }).status ?? 409;
    const code = (error as { code?: string }).code ?? "NO_PRIMARY_PHONE";
    return { ok: false, error: error instanceof Error ? error.message : "Voice is not configured.", code, status };
  }

  const db = await getDb();
  const conversation = await getConversation(command.businessId, command.conversationId);
  if (!conversation) {
    return { ok: false, error: "Conversation not found.", code: "NOT_FOUND", status: 404 };
  }
  const blocked = destinationRejection(callbackNumber) || destinationRejection(conversation.remotePhoneE164);
  if (blocked || phonesMatch(callbackNumber, caller.phoneE164)) {
    return { ok: false, error: blocked || "Choose a callback number outside this line.", code: "DESTINATION_NOT_ALLOWED", status: 400 };
  }
  if (phonesMatch(conversation.remotePhoneE164, caller.phoneE164)) {
    return {
      ok: false,
      error: "That is this workspace's own calling number, so the call would loop back to itself. Choose a different destination number.",
      code: "SELF_CALL",
      status: 400,
    };
  }

  const now = new Date();
  const bridgeMode = env.TWILIO_CELLULAR_BRIDGE_MODE;
  const callId = newId();
  const conferenceName = bridgeMode === "direct" ? null : `obp-${callId}-${randomBytes(12).toString("hex")}`;
  const inserted = await db
    .insert(calls)
    .values({
      id: callId,
      businessId: command.businessId,
      businessPhoneNumberId: caller.id,
      callerIdE164: caller.phoneE164,
      operatorCallbackLast4: callbackNumber.slice(-4),
      conversationId: conversation.id,
      clientCallId: command.clientCallId,
      remotePhoneE164: conversation.remotePhoneE164,
      direction: "outbound",
      kind: "human",
      mode: "cellular",
      cellularBridgeMode: bridgeMode,
      conferenceName,
      status: "initiated",
      initiatedByUserId: command.user.id,
      initiatedByName: command.user.name,
      createdAt: now,
      updatedAt: now,
    })
    .onConflictDoNothing()
    .returning();
  const row = inserted[0];
  if (!row) {
    const claimed = await getCallByClientId(command.clientCallId);
    if (!claimed) {
      return { ok: false, error: "Failed to claim call.", code: "CLAIM_FAILED", status: 500 };
    }
    if (claimed.initiatedByUserId !== command.user.id || claimed.conversationId !== command.conversationId) {
      return { ok: false, error: "Call id already used for another call.", code: "IDEMPOTENCY_CONFLICT", status: 409 };
    }
    if (claimed.twilioParentSid) {
      return { ok: false, error: "This call was already placed.", code: "ALREADY_DIALED", status: 409 };
    }
    if (TERMINAL_VOICE_STATUSES.has(claimed.status)) return { ok: false, error: "This call has ended.", code: "ALREADY_ENDED", status: 409 };
    // In-flight replay (double tap while the first request is still dialing):
    // return the claimed call without placing a second provider leg.
    logInfo("voice.cellular.replay", { callId: claimed.id });
    return { ok: true, callId: claimed.id, status: claimed.status ?? "initiated", replayed: true };
  }

  try {
    await assertVoiceRateLimit(command.user.id, conversation.id);
  } catch (error) {
    const message = error instanceof Error ? error.message : "Rate limited";
    await db
      .update(calls)
      .set({ status: "canceled", errorCode: "RATE_LIMIT", errorMessage: message, updatedAt: new Date() })
      .where(eq(calls.id, row.id));
    return { ok: false, error: message, code: "RATE_LIMIT", status: 429 };
  }

  return dialOperatorLeg(row.id, callbackNumber, conversation.remotePhoneE164, caller.phoneE164, bridgeMode, conferenceName);
}

/** Signed conference and leg callbacks. The query contains only the internal call ID. */
export async function applyCellularStatus(callId: string, kind: "operator" | "customer" | "conference", params: TwilioFormParams): Promise<void> {
  const row = await getCallById(callId);
  if (!row || row.mode !== "cellular" || row.cellularBridgeMode === "direct" || !row.conferenceName) return;
  const sid = params.CallSid;
  const event = params.StatusCallbackEvent;
  const db = await getDb();
  if (kind === "conference") {
    if (params.FriendlyName !== row.conferenceName || !/^CF[0-9a-fA-F]{32}$/.test(params.ConferenceSid ?? "")) return;
    await db.update(calls).set({ conferenceSid: params.ConferenceSid, updatedAt: new Date() }).where(and(eq(calls.id, row.id), isNull(calls.conferenceSid)));
    if (event === "participant-join" && sid && /^CA[0-9a-fA-F]{32}$/.test(sid) && (sid === row.twilioParentSid || !row.twilioParentSid) && !TERMINAL_VOICE_STATUSES.has(row.status)) {
      if (!row.twilioParentSid) await db.update(calls).set({ twilioParentSid: sid }).where(and(eq(calls.id, row.id), isNull(calls.twilioParentSid)));
      const claimed = await db.update(calls).set({ customerDialRequestedAt: new Date(), status: "ringing", updatedAt: new Date() })
        .where(and(eq(calls.id, row.id), isNull(calls.customerDialRequestedAt), ne(calls.status, "canceled"))).returning({ id: calls.id });
      if (!claimed[0]) return;
      logInfo("voice.conference.operator_joined", { callId, sid, conferenceSid: params.ConferenceSid });
      let customerSid: string | null = null;
      try {
        if (destinationRejection(row.remotePhoneE164)) throw new Error("Destination no longer allowed");
        const created = await getProvider().createCustomerLeg?.({
          to: row.remotePhoneE164, from: row.callerIdE164!,
          twiml: buildConferenceTwiml({ name: row.conferenceName, callId, buffer: row.cellularBridgeMode === "conference-medium" ? "medium" : "small" }),
          statusCallback: conferenceCallbackUrl(callId, "customer"),
        });
        if (!created) throw new Error("Customer dial provider unavailable");
        customerSid = created.sid;
        await db.update(calls).set({ twilioChildSid: created.sid, updatedAt: new Date() }).where(eq(calls.id, row.id));
        logInfo("voice.conference.customer_created", { callId, sid: created.sid });
        const current = await getCallById(callId);
        if (current && TERMINAL_VOICE_STATUSES.has(current.status)) await getProvider().completeCall(created.sid);
      } catch {
        logWarn("voice.conference.customer_failed", { callId });
        if (customerSid) await getProvider().completeCall(customerSid).catch(() => logWarn("voice.conference.customer_release_failed", { callId }));
        await db.update(calls).set({ status: "failed", errorCode: "CUSTOMER_DIAL_FAILED", endedAt: new Date(), updatedAt: new Date() }).where(eq(calls.id, row.id));
        await getProvider().completeCall(sid).catch(() => logWarn("voice.conference.operator_release_failed", { callId }));
      }
    }
    if (event === "conference-end") {
      logInfo("voice.conference.ended", { callId, conferenceSid: params.ConferenceSid });
      const current = await getCallById(callId);
      if (current && !TERMINAL_VOICE_STATUSES.has(current.status)) {
        await db.update(calls).set({ status: current.answeredAt ? "completed" : "no-answer", endedAt: new Date(), updatedAt: new Date() }).where(eq(calls.id, callId));
      }
    }
    if (event === "participant-leave") logInfo("voice.conference.participant_left", { callId, sid });
    return;
  }
  if (!sid || !/^CA[0-9a-fA-F]{32}$/.test(sid)) return;
  const role = kind;
  if (role === "customer" && !row.customerDialRequestedAt) return;
  if (role === "operator" && row.twilioParentSid && row.twilioParentSid !== sid) return;
  if (role === "customer" && row.twilioChildSid && row.twilioChildSid !== sid) return;
  if (role === "operator" && !row.twilioParentSid) await db.update(calls).set({ twilioParentSid: sid }).where(and(eq(calls.id, row.id), isNull(calls.twilioParentSid)));
  if (role === "customer" && !row.twilioChildSid && row.customerDialRequestedAt) await db.update(calls).set({ twilioChildSid: sid }).where(and(eq(calls.id, row.id), isNull(calls.twilioChildSid)));
  const status = params.CallStatus;
  if (role === "customer" && status === "in-progress" && !TERMINAL_VOICE_STATUSES.has(row.status)) {
    await db.update(calls).set({ status: "in-progress", answeredAt: row.answeredAt ?? new Date(), updatedAt: new Date() }).where(eq(calls.id, row.id));
    logInfo("voice.conference.customer_answered", { callId, sid });
  }
  if (!status || !TERMINAL_VOICE_STATUSES.has(status)) return;
  const current = await getCallById(callId);
  if (!current || TERMINAL_VOICE_STATUSES.has(current.status)) return;
  const finalStatus = status !== "completed" ? status : !current.answeredAt ? "no-answer" : "completed";
  const seconds = Number.parseInt(params.CallDuration ?? "", 10);
  await db.update(calls).set({ status: finalStatus, endedAt: new Date(), durationSeconds: role === "customer" && Number.isFinite(seconds) && seconds >= 0 && seconds <= 86400 ? seconds : current.durationSeconds, updatedAt: new Date() }).where(eq(calls.id, row.id));
  const otherSid = role === "operator" ? current.twilioChildSid : current.twilioParentSid;
  if (otherSid) await getProvider().completeCall(otherSid).catch(() => logWarn("voice.conference.peer_release_failed", { callId }));
}

/**
 * Hang up a cellular call from the app. Best effort on the Twilio leg, the
 * operator's native phone hangup always works regardless, and the
 * voice-status callback finalizes the row.
 */
export async function cancelCellularCall(input: { callId: string; businessId?: string; userId?: string }): Promise<CancelCellularCallResult> {
  const row = await getCallById(input.callId);
  if (!row || (input.businessId && row.businessId !== input.businessId) || (input.userId && row.initiatedByUserId !== input.userId)) {
    return { ok: false, error: "Call not found.", code: "NOT_FOUND", status: 404 };
  }
  if ((row.mode ?? "browser") !== "cellular") {
    return { ok: false, error: "Only cellular calls can be hung up from the server.", code: "WRONG_MODE", status: 400 };
  }
  if (row.status && TERMINAL_VOICE_STATUSES.has(row.status)) {
    return { ok: true, alreadyEnded: true };
  }
  if (row.twilioParentSid) {
    const db = await getDb();
    await db.update(calls).set({ status: "canceled", endedAt: new Date(), updatedAt: new Date() }).where(eq(calls.id, row.id));
    try {
      await getProvider().completeCall(row.twilioParentSid);
    } catch {
      logWarn("voice.cellular.hangup_failed", { callId: row.id });
    }
    if (row.cellularBridgeMode !== "direct" && row.twilioChildSid) {
      await getProvider().completeCall(row.twilioChildSid).catch(() => logWarn("voice.cellular.customer_hangup_failed", { callId: row.id }));
    }
    return { ok: true, alreadyEnded: false };
  }
  const db = await getDb();
  const now = new Date();
  await db
    .update(calls)
    .set({ status: "canceled", endedAt: now, updatedAt: now })
    .where(eq(calls.id, row.id));
  return { ok: true, alreadyEnded: false };
}
