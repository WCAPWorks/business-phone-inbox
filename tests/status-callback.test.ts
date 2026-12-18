import { DETAILING_BUSINESS_ID } from "@/lib/business/ids";
import { describe, expect, it } from "vitest";
import twilio from "twilio";
import { eq } from "drizzle-orm";
import { conversations, messages } from "@/db/schema";
import { newId } from "@/lib/crypto";
import { getDb } from "@/lib/db";
import { applyStatusCallback } from "@/lib/messages/status-callback";
import { POST as statusPost } from "@/app/api/twilio/status/route";
import { webhookUrl } from "@/lib/twilio/validate";

async function seedOutbound(sid: string, status = "queued") {
  const db = await getDb();
  const conversationId = newId();
  const now = new Date();
  await db.insert(conversations).values({ businessId: DETAILING_BUSINESS_ID,
    id: conversationId,
    remotePhoneE164: `+1902555${sid.slice(-4)}`,
    createdAt: now,
    updatedAt: now,
  });
  const messageId = newId();
  await db.insert(messages).values({ businessId: DETAILING_BUSINESS_ID,
    id: messageId,
    conversationId,
    direction: "outbound",
    body: "Hi",
    twilioSid: sid,
    providerStatus: status,
    createdAt: now,
    numMedia: 0,
  });
  return { conversationId, messageId };
}

function signedStatus(params: Record<string, string>, token = process.env.TWILIO_AUTH_TOKEN!) {
  const url = webhookUrl("/api/twilio/status");
  const signature = twilio.getExpectedTwilioSignature(token, url, params);
  return new Request(url, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded", "X-Twilio-Signature": signature },
    body: new URLSearchParams(params),
  });
}

describe("status callbacks", () => {
  it("accepts a valid signature and updates sent/delivered/failed", async () => {
    const sid = "SMaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa1";
    await seedOutbound(sid);
    const sent = await statusPost(signedStatus({ MessageSid: sid, MessageStatus: "sent" }));
    expect(sent.status).toBe(200);
    const delivered = await statusPost(signedStatus({ MessageSid: sid, MessageStatus: "delivered" }));
    expect(delivered.status).toBe(200);
    const db = await getDb();
    const [row] = await db.select().from(messages).where(eq(messages.twilioSid, sid));
    expect(row?.providerStatus).toBe("delivered");
  });

  it("rejects invalid signatures", async () => {
    const response = await statusPost(signedStatus({ MessageSid: "SMx", MessageStatus: "sent" }, "nope"));
    expect(response.status).toBe(403);
  });

  it("records failed and undelivered", async () => {
    const sid = "SMaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa2";
    await seedOutbound(sid);
    await applyStatusCallback({ MessageSid: sid, MessageStatus: "undelivered", ErrorCode: "30007" });
    const db = await getDb();
    const [row] = await db.select().from(messages).where(eq(messages.twilioSid, sid));
    expect(row?.providerStatus).toBe("undelivered");
    expect(row?.errorCode).toBe("30007");
  });

  it("ignores extra unknown Twilio fields and duplicate callbacks", async () => {
    const sid = "SMaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa3";
    await seedOutbound(sid, "sent");
    await applyStatusCallback({ MessageSid: sid, MessageStatus: "sent", FutureField: "x" });
    await applyStatusCallback({ MessageSid: sid, MessageStatus: "sent" });
    const db = await getDb();
    const [row] = await db.select().from(messages).where(eq(messages.twilioSid, sid));
    expect(row?.providerStatus).toBe("sent");
  });

  it("does not regress delivered back to queued", async () => {
    const sid = "SMaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa4";
    await seedOutbound(sid, "delivered");
    await applyStatusCallback({ MessageSid: sid, MessageStatus: "queued" });
    const db = await getDb();
    const [row] = await db.select().from(messages).where(eq(messages.twilioSid, sid));
    expect(row?.providerStatus).toBe("delivered");
  });
});
