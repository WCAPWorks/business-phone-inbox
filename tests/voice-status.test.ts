import { DETAILING_BUSINESS_ID, DETAILING_PHONE_E164 } from "@/lib/business/ids";
import { beforeEach, describe, expect, it } from "vitest";
import twilio from "twilio";
import { eq } from "drizzle-orm";
import { calls, conversations } from "@/db/schema";
import { newId } from "@/lib/crypto";
import { getDb } from "@/lib/db";
import { resetEnvCache } from "@/lib/env";
import { webhookUrl } from "@/lib/twilio/validate";
import { applyVoiceStatusCallback } from "@/lib/voice/status";
import { POST as voiceStatusPost } from "@/app/api/twilio/voice-status/route";

async function seedDialedCall(status = "dialing") {
  const db = await getDb();
  const conversationId = newId();
  const now = new Date();
  await db.insert(conversations).values({ businessId: DETAILING_BUSINESS_ID,
    id: conversationId,
    remotePhoneE164: `+1902555${String(Math.floor(Math.random() * 9000) + 1000)}`,
    createdAt: now,
    updatedAt: now,
  });
  const parentSid = `CA${newId().replace(/-/g, "").slice(0, 30)}`;
  const callId = newId();
  await db.insert(calls).values({ businessId: DETAILING_BUSINESS_ID, callerIdE164: DETAILING_PHONE_E164,
    id: callId,
    conversationId,
    clientCallId: crypto.randomUUID(),
    twilioParentSid: parentSid,
    remotePhoneE164: `+19025550142`,
    direction: "outbound",
    kind: "human",
    status,
    initiatedByUserId: "user-alex",
    initiatedByName: "Alex",
    createdAt: now,
    updatedAt: now,
  });
  return { callId, parentSid };
}

function signedVoiceStatus(params: Record<string, string>, token = process.env.TWILIO_AUTH_TOKEN!) {
  const url = webhookUrl("/api/twilio/voice-status");
  const signature = twilio.getExpectedTwilioSignature(token, url, params);
  return new Request(url, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded", "X-Twilio-Signature": signature },
    body: new URLSearchParams(params),
  });
}

async function readCall(callId: string) {
  const db = await getDb();
  const [row] = await db.select().from(calls).where(eq(calls.id, callId));
  return row!;
}

describe("voice status callbacks", () => {
  beforeEach(() => {
    process.env.TWILIO_VOICE_ENABLED = "true";
    resetEnvCache();
  });

  it("advances ringing to answered to completed with duration", async () => {
    const { callId, parentSid } = await seedDialedCall();
    const ringing = await voiceStatusPost(signedVoiceStatus({ CallSid: parentSid, CallStatus: "ringing" }));
    expect(ringing.status).toBe(200);
    expect((await readCall(callId)).status).toBe("ringing");
    await applyVoiceStatusCallback({ CallSid: parentSid, CallStatus: "in-progress" });
    const answered = await readCall(callId);
    expect(answered.status).toBe("in-progress");
    expect(answered.answeredAt).not.toBeNull();
    await applyVoiceStatusCallback({ CallSid: parentSid, CallStatus: "completed", CallDuration: "97" });
    const done = await readCall(callId);
    expect(done.status).toBe("completed");
    expect(done.durationSeconds).toBe(97);
    expect(done.endedAt).not.toBeNull();
  });

  it("maps queued legs to dialing", async () => {
    const { callId, parentSid } = await seedDialedCall("initiated");
    await applyVoiceStatusCallback({ CallSid: parentSid, CallStatus: "queued" });
    expect((await readCall(callId)).status).toBe("dialing");
  });

  it("records the child leg from the Dial action", async () => {
    const { callId, parentSid } = await seedDialedCall("ringing");
    await applyVoiceStatusCallback({
      CallSid: parentSid,
      DialCallSid: "CAchildleg00000000000000000001",
      DialCallStatus: "completed",
      DialCallDuration: "45",
    });
    const row = await readCall(callId);
    expect(row.twilioChildSid).toBe("CAchildleg00000000000000000001");
    expect(row.status).toBe("completed");
    expect(row.durationSeconds).toBe(45);
  });

  it("records failed legs with the provider code", async () => {
    const { callId, parentSid } = await seedDialedCall("ringing");
    await applyVoiceStatusCallback({ CallSid: parentSid, CallStatus: "failed", ErrorCode: "31210" });
    const row = await readCall(callId);
    expect(row.status).toBe("failed");
    expect(row.errorCode).toBe("31210");
    expect(row.endedAt).not.toBeNull();
  });

  it("ignores duplicates and never regresses terminal states", async () => {
    const { callId, parentSid } = await seedDialedCall("completed");
    await applyVoiceStatusCallback({ CallSid: parentSid, CallStatus: "completed", CallDuration: "12" });
    await applyVoiceStatusCallback({ CallSid: parentSid, CallStatus: "ringing" });
    const row = await readCall(callId);
    expect(row.status).toBe("completed");
  });

  it("acknowledges unknown legs without changing anything", async () => {
    const response = await voiceStatusPost(signedVoiceStatus({ CallSid: "CAunknownleg000000000000001", CallStatus: "completed" }));
    expect(response.status).toBe(200);
  });

  it("rejects invalid signatures", async () => {
    const { parentSid } = await seedDialedCall();
    const response = await voiceStatusPost(signedVoiceStatus({ CallSid: parentSid, CallStatus: "ringing" }, "nope"));
    expect(response.status).toBe(403);
  });
});
