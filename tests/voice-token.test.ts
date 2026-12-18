import { DETAILING_BUSINESS_ID } from "@/lib/business/ids";
import { beforeEach, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { calls, conversations } from "@/db/schema";
import { newId } from "@/lib/crypto";
import { getDb } from "@/lib/db";
import { resetEnvCache } from "@/lib/env";
import { buildVoiceAccessToken, mintVoiceToken, voiceIdentityForUser } from "@/lib/voice/token";

const user = { id: "user-alex", email: "alex@example.test", name: "Alex" };
const otherUser = { id: "user-sam", email: "sam@example.test", name: "Sam" };

async function seedConversation(phone = `+1902555${String(Math.floor(Math.random() * 9000) + 1000)}`) {
  const db = await getDb();
  const id = newId();
  const now = new Date();
  await db.insert(conversations).values({ businessId: DETAILING_BUSINESS_ID, id, remotePhoneE164: phone, createdAt: now, updatedAt: now });
  return { id, phone };
}

type VoiceJwtPayload = {
  iss: string;
  sub: string;
  iat: number;
  exp: number;
  grants: {
    identity: string;
    voice: {
      outgoing: { application_sid: string };
      incoming?: { allow: boolean };
    };
  };
};

function decodeJwtPayload(jwt: string): VoiceJwtPayload {
  const [, payload] = jwt.split(".");
  return JSON.parse(Buffer.from(payload!, "base64url").toString("utf8")) as VoiceJwtPayload;
}

/** Twilio omits `incoming` entirely when incomingAllow is false. */
function assertOutboundOnlyGrant(payload: VoiceJwtPayload, applicationSid: string) {
  expect(payload.grants.voice.outgoing.application_sid).toBe(applicationSid);
  expect(payload.grants.voice.incoming).toBeUndefined();
}

describe("voice tokens", () => {
  beforeEach(() => {
    process.env.TWILIO_VOICE_ENABLED = "true";
    resetEnvCache();
  });

  it("mints an outbound-only grant for the configured TwiML app", async () => {
    const { id } = await seedConversation();
    const result = await mintVoiceToken({ businessId: DETAILING_BUSINESS_ID, user, conversationId: id, clientCallId: crypto.randomUUID() });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const payload = decodeJwtPayload(result.token);
    expect(payload.iss).toBe(process.env.TWILIO_VOICE_API_KEY_SID);
    expect(payload.sub).toBe(process.env.TWILIO_ACCOUNT_SID);
    assertOutboundOnlyGrant(payload, process.env.TWILIO_VOICE_TWIML_APP_SID!);
    expect(JSON.stringify(payload)).not.toContain(process.env.TWILIO_VOICE_API_KEY_SECRET);
    expect(payload.exp - payload.iat).toBe(600);
    expect(result.replayed).toBe(false);
    expect(Object.keys(result).sort()).toEqual(["callId", "expiresAt", "ok", "replayed", "token"].sort());
  });

  it("keeps the production grant on the production app when preflight is configured", async () => {
    process.env.TWILIO_VOICE_PREFLIGHT_TWIML_APP_SID = "APpppppppppppppppppppppppppppppppp";
    resetEnvCache();
    const { id } = await seedConversation();
    const result = await mintVoiceToken({ businessId: DETAILING_BUSINESS_ID, user, conversationId: id, clientCallId: crypto.randomUUID() });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const payload = decodeJwtPayload(result.token);
    assertOutboundOnlyGrant(payload, process.env.TWILIO_VOICE_TWIML_APP_SID!);
    expect(payload.grants.voice.outgoing.application_sid).not.toBe(process.env.TWILIO_VOICE_PREFLIGHT_TWIML_APP_SID);
  });

  it("buildVoiceAccessToken never allows inbound", () => {
    const jwt = buildVoiceAccessToken({
      accountSid: "ACx",
      apiKeySid: "SKx",
      apiKeySecret: "secret",
      identity: "op_1",
      twimlAppSid: "APx",
      ttlSeconds: 120,
    });
    const payload = decodeJwtPayload(jwt);
    expect(payload.grants.identity).toBe("op_1");
    assertOutboundOnlyGrant(payload, "APx");
  });

  it("records native mode and rejects a browser replay of the same id", async () => {
    const { id } = await seedConversation();
    const clientCallId = crypto.randomUUID();
    const native = await mintVoiceToken({ businessId: DETAILING_BUSINESS_ID, user, conversationId: id, clientCallId, mode: "native" });
    expect(native.ok).toBe(true);
    if (!native.ok) return;
    const db = await getDb();
    const [row] = await db.select().from(calls).where(eq(calls.id, native.callId));
    expect(row?.mode).toBe("native");
    const wrongMode = await mintVoiceToken({ businessId: DETAILING_BUSINESS_ID, user, conversationId: id, clientCallId });
    expect(wrongMode.ok).toBe(false);
    if (!wrongMode.ok) expect(wrongMode.code).toBe("IDEMPOTENCY_CONFLICT");
  });

  it("maps operators to safe device identities", () => {
    expect(voiceIdentityForUser("user-alex")).toBe("user_useralex");
    expect(voiceIdentityForUser("user-sam")).toMatch(/^user_[0-9a-f]{32}$/);
    const fallback = voiceIdentityForUser("weird id:with spaces");
    expect(fallback).toMatch(/^[A-Za-z0-9_]{1,121}$/);
  });

  it("replays the same clientCallId without a second row", async () => {
    const { id } = await seedConversation();
    const clientCallId = crypto.randomUUID();
    const first = await mintVoiceToken({ businessId: DETAILING_BUSINESS_ID, user, conversationId: id, clientCallId });
    const second = await mintVoiceToken({ businessId: DETAILING_BUSINESS_ID, user, conversationId: id, clientCallId });
    expect(first.ok && second.ok).toBe(true);
    if (first.ok && second.ok) {
      expect(second.replayed).toBe(true);
      expect(second.callId).toBe(first.callId);
    }
    const db = await getDb();
    const rows = await db.select().from(calls).where(eq(calls.clientCallId, clientCallId));
    expect(rows).toHaveLength(1);
  });

  it("rejects a reused call id for a different conversation or user", async () => {
    const first = await seedConversation();
    const second = await seedConversation();
    const clientCallId = crypto.randomUUID();
    const ok = await mintVoiceToken({ businessId: DETAILING_BUSINESS_ID, user, conversationId: first.id, clientCallId });
    expect(ok.ok).toBe(true);
    const conflict = await mintVoiceToken({ businessId: DETAILING_BUSINESS_ID, user: otherUser, conversationId: second.id, clientCallId });
    expect(conflict.ok).toBe(false);
    if (!conflict.ok) expect(conflict.code).toBe("IDEMPOTENCY_CONFLICT");
  });

  it("refuses a second token once the call was dialed", async () => {
    const db = await getDb();
    const { id } = await seedConversation();
    const clientCallId = crypto.randomUUID();
    const first = await mintVoiceToken({ businessId: DETAILING_BUSINESS_ID, user, conversationId: id, clientCallId });
    expect(first.ok).toBe(true);
    if (!first.ok) return;
    await db.update(calls).set({ twilioParentSid: "CA dialed" }).where(eq(calls.id, first.callId));
    const second = await mintVoiceToken({ businessId: DETAILING_BUSINESS_ID, user, conversationId: id, clientCallId });
    expect(second.ok).toBe(false);
    if (!second.ok) expect(second.code).toBe("ALREADY_DIALED");
  });

  it("refuses when the kill switch is off", async () => {
    process.env.TWILIO_VOICE_ENABLED = "false";
    resetEnvCache();
    const { id } = await seedConversation();
    const result = await mintVoiceToken({ businessId: DETAILING_BUSINESS_ID, user, conversationId: id, clientCallId: crypto.randomUUID() });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.code).toBe("VOICE_DISABLED");
      expect(result.status).toBe(403);
    }
  });

  it("refuses when voice credentials are missing", async () => {
    const saved = process.env.TWILIO_VOICE_API_KEY_SECRET;
    delete process.env.TWILIO_VOICE_API_KEY_SECRET;
    resetEnvCache();
    try {
      const { id } = await seedConversation();
      const result = await mintVoiceToken({ businessId: DETAILING_BUSINESS_ID, user, conversationId: id, clientCallId: crypto.randomUUID() });
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.code).toBe("VOICE_NOT_CONFIGURED");
    } finally {
      process.env.TWILIO_VOICE_API_KEY_SECRET = saved;
      resetEnvCache();
    }
  });

  it("enforces the per-user call rate limit", async () => {
    process.env.VOICE_RATE_LIMIT_PER_USER_PER_MINUTE = "1";
    resetEnvCache();
    try {
      const first = await seedConversation();
      const second = await seedConversation();
      const one = await mintVoiceToken({ businessId: DETAILING_BUSINESS_ID, user: otherUser, conversationId: first.id, clientCallId: crypto.randomUUID() });
      expect(one.ok).toBe(true);
      const two = await mintVoiceToken({ businessId: DETAILING_BUSINESS_ID, user: otherUser, conversationId: second.id, clientCallId: crypto.randomUUID() });
      expect(two.ok).toBe(false);
      if (!two.ok) {
        expect(two.code).toBe("RATE_LIMIT");
        expect(two.status).toBe(429);
      }
    } finally {
      process.env.VOICE_RATE_LIMIT_PER_USER_PER_MINUTE = "100";
      resetEnvCache();
    }
  });

  it("404s for unknown conversations and 400s for bad ids", async () => {
    const missing = await mintVoiceToken({ businessId: DETAILING_BUSINESS_ID, user, conversationId: newId(), clientCallId: crypto.randomUUID() });
    expect(missing.ok).toBe(false);
    if (!missing.ok) expect(missing.status).toBe(404);
    const { id } = await seedConversation();
    const bad = await mintVoiceToken({ businessId: DETAILING_BUSINESS_ID, user, conversationId: id, clientCallId: "not-a-uuid" });
    expect(bad.ok).toBe(false);
    if (!bad.ok) expect(bad.status).toBe(400);
  });
});
