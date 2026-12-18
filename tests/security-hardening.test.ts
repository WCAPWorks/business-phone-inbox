import { DETAILING_BUSINESS_ID } from "@/lib/business/ids";
import { describe, expect, it } from "vitest";
import twilio from "twilio";
import { eq } from "drizzle-orm";
import { conversations, messages, pushSubscriptions } from "@/db/schema";
import { newId, secretsEqual } from "@/lib/crypto";
import { getDb } from "@/lib/db";
import { applyStatusCallback } from "@/lib/messages/status-callback";
import { deletePushSubscription } from "@/lib/push/notify";
import { resetWebhookRateLimitsForTests } from "@/lib/security/rate-limit";
import { shouldAcceptStatusUpdate } from "@/lib/twilio/status";
import { webhookUrl } from "@/lib/twilio/validate";
import { POST as inboundPost } from "@/app/api/twilio/inbound/route";
import { POST as statusPost } from "@/app/api/twilio/status/route";

async function seedOutbound(sid: string, status: string, deliveredAt: Date | null = null) {
  const db = await getDb();
  const now = new Date();
  const conversationId = newId();
  await db.insert(conversations).values({ businessId: DETAILING_BUSINESS_ID,
    id: conversationId,
    remotePhoneE164: `+1902555${sid.slice(-4)}`,
    createdAt: now,
    updatedAt: now,
  });
  await db.insert(messages).values({ businessId: DETAILING_BUSINESS_ID,
    id: newId(),
    conversationId,
    direction: "outbound",
    body: "Hi",
    twilioSid: sid,
    providerStatus: status,
    deliveredAt,
    createdAt: now,
    numMedia: 0,
  });
}

function signedStatus(params: Record<string, string>, ip: string) {
  const url = webhookUrl("/api/twilio/status");
  const signature = twilio.getExpectedTwilioSignature(process.env.TWILIO_AUTH_TOKEN!, url, params);
  return new Request(url, {
    method: "POST",
    headers: {
      "Content-Type": "application/x-www-form-urlencoded",
      "X-Twilio-Signature": signature,
      "X-Forwarded-For": ip,
    },
    body: new URLSearchParams(params),
  });
}

function unsignedInbound(params: Record<string, string>, ip: string) {
  const url = webhookUrl("/api/twilio/inbound");
  return new Request(url, {
    method: "POST",
    headers: {
      "Content-Type": "application/x-www-form-urlencoded",
      "X-Twilio-Signature": "bogus",
      "X-Forwarded-For": ip,
    },
    body: new URLSearchParams(params),
  });
}

describe("constant-time secret compare", () => {
  it("accepts equal secrets and rejects the rest", () => {
    expect(secretsEqual("abc123", "abc123")).toBe(true);
    expect(secretsEqual("abc123", "abc124")).toBe(false);
    expect(secretsEqual("abc123", "short")).toBe(false);
    expect(secretsEqual("abc123", "")).toBe(false);
  });
});

describe("terminal status monotonicity", () => {
  it("rejects any terminal -> different-terminal transition", () => {
    expect(shouldAcceptStatusUpdate("failed", "delivered")).toBe(false);
    expect(shouldAcceptStatusUpdate("delivered", "failed")).toBe(false);
    expect(shouldAcceptStatusUpdate("undelivered", "read")).toBe(false);
    expect(shouldAcceptStatusUpdate("canceled", "sent")).toBe(false);
  });

  it("treats exact replays as a no-op", () => {
    expect(shouldAcceptStatusUpdate("delivered", "delivered")).toBe(false);
    expect(shouldAcceptStatusUpdate("sent", "sent")).toBe(false);
    expect(shouldAcceptStatusUpdate("failed", "failed")).toBe(false);
  });

  it("still allows forward progress to terminal states", () => {
    expect(shouldAcceptStatusUpdate("queued", "failed")).toBe(true);
    expect(shouldAcceptStatusUpdate("sent", "delivered")).toBe(true);
    expect(shouldAcceptStatusUpdate(null, "delivered")).toBe(true);
  });

  it("does not flip failed to delivered at the DB layer", async () => {
    const sid = "SMcccccccccccccccccccccccccccccc01";
    await seedOutbound(sid, "failed");
    const result = await applyStatusCallback({ MessageSid: sid, MessageStatus: "delivered" });
    expect(result.updated).toBe(false);
    const db = await getDb();
    const [row] = await db.select().from(messages).where(eq(messages.twilioSid, sid));
    expect(row?.providerStatus).toBe("failed");
    expect(row?.deliveredAt).toBeNull();
  });

  it("does not rewrite deliveredAt on duplicate delivered callbacks", async () => {
    const sid = "SMcccccccccccccccccccccccccccccc02";
    const first = new Date("2026-01-01T00:00:00.000Z");
    await seedOutbound(sid, "delivered", first);
    const result = await applyStatusCallback({ MessageSid: sid, MessageStatus: "delivered" });
    expect(result.updated).toBe(false);
    const db = await getDb();
    const [row] = await db.select().from(messages).where(eq(messages.twilioSid, sid));
    expect(row?.providerStatus).toBe("delivered");
    expect(row?.deliveredAt?.toISOString()).toBe(first.toISOString());
  });
});

describe("push subscription ownership", () => {
  it("scopes deletes by user id", async () => {
    const db = await getDb();
    const now = new Date();
    const endpointA = "https://push.example/a-unique-endpoint-1";
    const endpointB = "https://push.example/b-unique-endpoint-1";
    await db.insert(pushSubscriptions).values([
      { id: newId(), userId: "user-a", endpoint: endpointA, p256dh: "p256dh-a", auth: "auth-a", createdAt: now, lastSeenAt: now },
      { id: newId(), userId: "user-b", endpoint: endpointB, p256dh: "p256dh-b", auth: "auth-b", createdAt: now, lastSeenAt: now },
    ]);
    // Cross-user delete must not remove another user's subscription.
    await deletePushSubscription(endpointA, "user-b");
    const [stillThere] = await db.select().from(pushSubscriptions).where(eq(pushSubscriptions.endpoint, endpointA));
    expect(stillThere?.userId).toBe("user-a");
    // Owner delete removes it.
    await deletePushSubscription(endpointA, "user-a");
    const gone = await db.select().from(pushSubscriptions).where(eq(pushSubscriptions.endpoint, endpointA));
    expect(gone).toHaveLength(0);
    // The other user's subscription is untouched throughout.
    const [other] = await db.select().from(pushSubscriptions).where(eq(pushSubscriptions.endpoint, endpointB));
    expect(other?.userId).toBe("user-b");
  });
});

describe("twilio webhook hardening", () => {
  it("rejects invalid signatures on both routes with 403", async () => {
    resetWebhookRateLimitsForTests();
    const badStatus = await statusPost(
      signedStatus({ MessageSid: "SMx", MessageStatus: "sent" }, "10.9.9.1"),
    );
    // Re-sign with the wrong token to force a mismatch.
    const url = webhookUrl("/api/twilio/status");
    const forged = new Request(url, {
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
        "X-Twilio-Signature": twilio.getExpectedTwilioSignature("wrong-token", url, { MessageSid: "SMx", MessageStatus: "sent" }),
        "X-Forwarded-For": "10.9.9.1",
      },
      body: new URLSearchParams({ MessageSid: "SMx", MessageStatus: "sent" }),
    });
    expect(badStatus.status).toBe(200); // unknown sid, valid sig: accepted, nothing to update
    expect((await statusPost(forged)).status).toBe(403);
    expect((await inboundPost(unsignedInbound({ MessageSid: "SMy" }, "10.9.9.2"))).status).toBe(403);
  });

  it("throttles status floods with 429", async () => {
    resetWebhookRateLimitsForTests();
    const sid = "SMdddddddddddddddddddddddddddddd01";
    let saw429 = false;
    let attempts = 0;
    for (let i = 0; i < 200 && !saw429; i++) {
      attempts += 1;
      const response = await statusPost(signedStatus({ MessageSid: sid, MessageStatus: "sent" }, "10.9.9.3"));
      if (response.status === 429) saw429 = true;
      else expect(response.status).toBe(200);
    }
    expect(saw429).toBe(true);
    expect(attempts).toBeGreaterThan(1);
  });

  it("throttles invalid-signature floods before validation", async () => {
    resetWebhookRateLimitsForTests();
    let saw429 = false;
    let saw403 = false;
    for (let i = 0; i < 200 && !saw429; i++) {
      const response = await inboundPost(unsignedInbound({ MessageSid: "SMflood" }, "10.9.9.4"));
      if (response.status === 429) saw429 = true;
      if (response.status === 403) saw403 = true;
    }
    expect(saw403).toBe(true);
    expect(saw429).toBe(true);
  });
});
