import { DETAILING_BUSINESS_ID, DETAILING_PHONE_E164 } from "@/lib/business/ids";
import { beforeEach, describe, expect, it } from "vitest";
import twilio from "twilio";
import { eq } from "drizzle-orm";
import { calls, conversations } from "@/db/schema";
import { BUSINESS_PHONE_E164 } from "@/lib/constants";
import { newId } from "@/lib/crypto";
import { getDb } from "@/lib/db";
import { resetEnvCache } from "@/lib/env";
import { webhookUrl } from "@/lib/twilio/validate";
import { buildOutboundDialTwiml, buildRejectTwiml, OUTBOUND_RINGBACK_TONE } from "@/lib/voice/twiml";
import { POST as voiceOutboundPost } from "@/app/api/twilio/voice-outbound/route";

const user = { id: "user-alex", email: "alex@example.test", name: "Alex" };

async function seedClaimedCall(phone = `+1902555${String(Math.floor(Math.random() * 9000) + 1000)}`) {
  const db = await getDb();
  const conversationId = newId();
  const now = new Date();
  await db.insert(conversations).values({ businessId: DETAILING_BUSINESS_ID, id: conversationId, remotePhoneE164: phone, createdAt: now, updatedAt: now });
  const callId = newId();
  const clientCallId = crypto.randomUUID();
  await db.insert(calls).values({ businessId: DETAILING_BUSINESS_ID, callerIdE164: DETAILING_PHONE_E164,
    id: callId,
    conversationId,
    clientCallId,
    remotePhoneE164: phone,
    direction: "outbound",
    kind: "human",
    status: "initiated",
    initiatedByUserId: user.id,
    initiatedByName: user.name,
    createdAt: now,
    updatedAt: now,
  });
  return { callId, clientCallId, phone };
}

function signedVoiceOutbound(params: Record<string, string>, token = process.env.TWILIO_AUTH_TOKEN!) {
  const url = webhookUrl("/api/twilio/voice-outbound");
  const signature = twilio.getExpectedTwilioSignature(token, url, params);
  return new Request(url, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded", "X-Twilio-Signature": signature },
    body: new URLSearchParams(params),
  });
}

describe("voice outbound TwiML", () => {
  beforeEach(() => {
    process.env.TWILIO_VOICE_ENABLED = "true";
    resetEnvCache();
  });

  it("dials the claimed number with the business caller id", async () => {
    const { clientCallId, phone } = await seedClaimedCall();
    const parentSid = `CA${newId().replace(/-/g, "").slice(0, 30)}`;
    const response = await voiceOutboundPost(
      signedVoiceOutbound({ CallSid: parentSid, To: phone, ObpCallId: clientCallId, AccountSid: process.env.TWILIO_ACCOUNT_SID! }),
    );
    expect(response.status).toBe(200);
    const xml = await response.text();
    expect(xml).toContain("<Dial");
    expect(xml).toContain(`callerId="${BUSINESS_PHONE_E164}"`);
    expect(xml).toContain(phone);
    const db = await getDb();
    const [row] = await db.select().from(calls).where(eq(calls.clientCallId, clientCallId));
    expect(row?.twilioParentSid).toBe(parentSid);
    expect(row?.status).toBe("dialing");
  });

  it("rejects invalid signatures", async () => {
    const { clientCallId, phone } = await seedClaimedCall();
    const response = await voiceOutboundPost(
      signedVoiceOutbound({ CallSid: "CAx", To: phone, ObpCallId: clientCallId }, "nope"),
    );
    expect(response.status).toBe(403);
  });

  it("rejects unknown call ids without dialing", async () => {
    const response = await voiceOutboundPost(
      signedVoiceOutbound({ CallSid: "CAunknown1", To: "+19025550101", ObpCallId: crypto.randomUUID() }),
    );
    expect(response.status).toBe(200);
    expect(await response.text()).toContain("<Reject");
  });

  it("rejects destinations that do not match the claimed call", async () => {
    const { clientCallId } = await seedClaimedCall("+19025550111");
    const response = await voiceOutboundPost(
      signedVoiceOutbound({ CallSid: "CAhijack1", To: "+19025559999", ObpCallId: clientCallId }),
    );
    expect(response.status).toBe(200);
    expect(await response.text()).toContain("<Reject");
    const db = await getDb();
    const [row] = await db.select().from(calls).where(eq(calls.clientCallId, clientCallId));
    expect(row?.twilioParentSid).toBeNull();
  });

  it("rejects a second dial for the same call id", async () => {
    const { clientCallId, phone } = await seedClaimedCall();
    const base = { To: phone, ObpCallId: clientCallId, AccountSid: process.env.TWILIO_ACCOUNT_SID! };
    const first = await voiceOutboundPost(signedVoiceOutbound({ ...base, CallSid: "CAdialonce1" }));
    expect(await first.text()).toContain("<Dial");
    const second = await voiceOutboundPost(signedVoiceOutbound({ ...base, CallSid: "CAdialonce2" }));
    expect(await second.text()).toContain("<Reject");
  });

  it("rejects new dials while the kill switch is off", async () => {
    process.env.TWILIO_VOICE_ENABLED = "false";
    resetEnvCache();
    const { clientCallId, phone } = await seedClaimedCall();
    const response = await voiceOutboundPost(
      signedVoiceOutbound({ CallSid: "CAswitchoff1", To: phone, ObpCallId: clientCallId }),
    );
    expect(response.status).toBe(200);
    expect(await response.text()).toContain("<Reject");
  });

  it("builds dial and reject documents directly", () => {
    const dial = buildOutboundDialTwiml({ callerId: DETAILING_PHONE_E164, toE164: "+19025550123" });
    expect(dial).toContain("<Dial");
    expect(dial).toContain(`callerId="${BUSINESS_PHONE_E164}"`);
    expect(dial).toContain("/api/twilio/voice-status");
    expect(dial).toContain("+19025550123");
    expect(buildRejectTwiml()).toContain("<Reject");
  });

  it("outbound native calls provide deterministic ringback", () => {
    const dial = buildOutboundDialTwiml({ callerId: DETAILING_PHONE_E164, toE164: "+19025550123" });
    expect(OUTBOUND_RINGBACK_TONE).toBe("us");
    expect(dial).toContain("<Dial");
    expect(dial).toContain('answerOnBridge="true"');
    expect(dial).toContain('ringTone="us"');
    expect(dial).toContain('timeout="30"');
    expect(dial).toContain(`callerId="${DETAILING_PHONE_E164}"`);
    expect(dial).toContain("<Number>+19025550123</Number>");
    expect(dial).not.toContain("<Conference");
    expect(dial).not.toContain("<Stream");
    expect(dial).not.toContain("<Record");
    expect(dial).not.toContain("record=");
  });
});
