import { eq } from "drizzle-orm";
import twilio from "twilio";
import { calls } from "@/db/schema";
import { requireVoicePhone } from "@/lib/business/access";
import { newId, sha256Hex } from "@/lib/crypto";
import { getDb } from "@/lib/db";
import { getEnv } from "@/lib/env";
import { getRuntimeTelecomConfig, isRuntimeVoiceConfigured } from "@/lib/twilio/runtime-config";
import { logInfo } from "@/lib/logging";
import { getConversation } from "@/lib/messages/queries";
import { destinationRejection } from "@/lib/phone";
import { assertVoiceRateLimit } from "@/lib/security/rate-limit";
import { getCallByClientId } from "@/lib/voice/queries";
import type { MintVoiceTokenCommand, MintVoiceTokenResult } from "@/lib/voice/types";
import { TERMINAL_VOICE_STATUSES } from "@/lib/voice/types";

/**
 * Twilio Device identities allow only alphanumerics + underscore (max 121
 * chars). The handle is derived from the auth user id, never the email.
 */
export function voiceIdentityForUser(userId: string): string {
  const compact = userId.replace(/[^a-zA-Z0-9]/g, "");
  if (compact.length >= 8 && compact.length <= 110) return `user_${compact}`;
  return `user_${sha256Hex(userId).slice(0, 32)}`;
}

export function buildVoiceAccessToken(input: {
  accountSid: string;
  apiKeySid: string;
  apiKeySecret: string;
  identity: string;
  twimlAppSid: string;
  ttlSeconds: number;
}): string {
  const token = new twilio.jwt.AccessToken(input.accountSid, input.apiKeySid, input.apiKeySecret, {
    identity: input.identity,
    ttl: input.ttlSeconds,
  });
  // Outbound only: this grant must never allow inbound. The client also never
  // calls device.register(), so nothing can route calls to the browser.
  token.addGrant(
    new twilio.jwt.AccessToken.VoiceGrant({
      outgoingApplicationSid: input.twimlAppSid,
      incomingAllow: false,
    }),
  );
  return token.toJwt();
}

function mintJwt(env: {
  TWILIO_ACCOUNT_SID: string;
  TWILIO_VOICE_API_KEY_SID: string;
  TWILIO_VOICE_API_KEY_SECRET: string;
  TWILIO_VOICE_TWIML_APP_SID: string;
  TWILIO_VOICE_TOKEN_TTL_SECONDS: number;
}, user: { id: string; email: string }) {
  return {
    token: buildVoiceAccessToken({
      accountSid: env.TWILIO_ACCOUNT_SID,
      apiKeySid: env.TWILIO_VOICE_API_KEY_SID,
      apiKeySecret: env.TWILIO_VOICE_API_KEY_SECRET,
      identity: voiceIdentityForUser(user.id),
      twimlAppSid: env.TWILIO_VOICE_TWIML_APP_SID,
      ttlSeconds: env.TWILIO_VOICE_TOKEN_TTL_SECONDS,
    }),
    expiresAt: new Date(Date.now() + env.TWILIO_VOICE_TOKEN_TTL_SECONDS * 1000).toISOString(),
  };
}

function uuidLike(value: string) {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);
}

export async function mintVoiceToken(command: MintVoiceTokenCommand): Promise<MintVoiceTokenResult> {
  const env = getEnv();
  const config = await getRuntimeTelecomConfig();
  if (!uuidLike(command.clientCallId)) {
    return { ok: false, error: "Invalid client call id.", code: "BAD_CLIENT_CALL_ID", status: 400 };
  }
  if (!config.voiceEnabled) {
    return { ok: false, error: "Phone calling is turned off.", code: "VOICE_DISABLED", status: 403 };
  }
  if (!isRuntimeVoiceConfigured(config) || !config.accountSid) {
    return { ok: false, error: "Phone calling isn't finished setting up yet.", code: "VOICE_NOT_CONFIGURED", status: 503 };
  }

  const db = await getDb();
  const conversation = await getConversation(command.businessId, command.conversationId);
  if (!conversation) {
    return { ok: false, error: "Conversation not found.", code: "NOT_FOUND", status: 404 };
  }
  const destinationMessage = destinationRejection(conversation.remotePhoneE164);
  if (destinationMessage) {
    return { ok: false, error: destinationMessage, code: "DESTINATION_NOT_ALLOWED", status: 400 };
  }
  let caller: { id: string; phoneE164: string };
  try {
    caller = await requireVoicePhone(command.businessId);
  } catch (error) {
    const status = (error as { status?: number }).status ?? 409;
    const code = (error as { code?: string }).code ?? "NO_PRIMARY_PHONE";
    return { ok: false, error: error instanceof Error ? error.message : "Voice is not configured.", code, status };
  }

  const now = new Date();
  const inserted = await db
    .insert(calls)
    .values({
      id: newId(),
      businessId: command.businessId,
      businessPhoneNumberId: caller.id,
      callerIdE164: caller.phoneE164,
      conversationId: conversation.id,
      clientCallId: command.clientCallId,
      remotePhoneE164: conversation.remotePhoneE164,
      direction: "outbound",
      kind: "human",
      mode: command.mode ?? "browser",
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
    if (claimed.initiatedByUserId !== command.user.id || claimed.conversationId !== command.conversationId || claimed.mode !== (command.mode ?? "browser")) {
      return { ok: false, error: "Call id already used for another call.", code: "IDEMPOTENCY_CONFLICT", status: 409 };
    }
    if (claimed.twilioParentSid || TERMINAL_VOICE_STATUSES.has(claimed.status)) {
      // A dial is already in flight or done for this id: never double-dial.
      return { ok: false, error: "This call was already placed.", code: "ALREADY_DIALED", status: 409 };
    }
    logInfo("voice.token.replay", { callId: claimed.id });
    return {
      ok: true,
      ...mintJwt(
        {
          TWILIO_ACCOUNT_SID: config.accountSid,
          TWILIO_VOICE_API_KEY_SID: config.voiceApiKeySid!,
          TWILIO_VOICE_API_KEY_SECRET: config.voiceApiKeySecret!,
          TWILIO_VOICE_TWIML_APP_SID: config.voiceTwimlAppSid!,
          TWILIO_VOICE_TOKEN_TTL_SECONDS: env.TWILIO_VOICE_TOKEN_TTL_SECONDS,
        },
        command.user,
      ),
      callId: claimed.id,
      replayed: true,
    };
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

  logInfo("voice.token.minted", { callId: row.id });
  return {
    ok: true,
    ...mintJwt(
      {
        TWILIO_ACCOUNT_SID: config.accountSid,
        TWILIO_VOICE_API_KEY_SID: config.voiceApiKeySid!,
        TWILIO_VOICE_API_KEY_SECRET: config.voiceApiKeySecret!,
        TWILIO_VOICE_TWIML_APP_SID: config.voiceTwimlAppSid!,
        TWILIO_VOICE_TOKEN_TTL_SECONDS: env.TWILIO_VOICE_TOKEN_TTL_SECONDS,
      },
      command.user,
    ),
    callId: row.id,
    replayed: false,
  };
}
