import { DETAILING_BUSINESS_ID, DETAILING_SLUG } from "@/lib/business/ids";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { sendNotification } from "web-push";
import { inArray } from "drizzle-orm";
import { conversations, pushSubscriptions } from "@/db/schema";
import { newId } from "@/lib/crypto";
import { getDb } from "@/lib/db";
import { resetEnvCache } from "@/lib/env";
import { notifyOutbound } from "@/lib/push/notify";
import { sendOutboundSms } from "@/lib/messages/send";
import { mockSmsProvider } from "@/lib/twilio/mock-provider";
import { setSmsProviderForTests } from "@/lib/twilio/provider";

vi.mock("web-push", () => ({
  setVapidDetails: vi.fn(),
  sendNotification: vi.fn(async () => ({})),
}));

const sender = { id: "user-alex", email: "alex@example.test", name: "Alex" };
const other = { id: "user-sam", email: "sam@example.test", name: "Sam" };
const createdEndpoints: string[] = [];

let phoneCounter = 0;

async function seedConversation(displayName = "Sam") {
  const db = await getDb();
  const id = newId();
  const now = new Date();
  phoneCounter += 1;
  await db.insert(conversations).values({ businessId: DETAILING_BUSINESS_ID,
    id,
    remotePhoneE164: `+1604555${String(2000 + (phoneCounter % 7000))}`,
    displayName,
    createdAt: now,
    updatedAt: now,
  });
  return id;
}

async function seedSub(userId: string, tag: string) {
  const db = await getDb();
  const now = new Date();
  const endpoint = `https://push.example/sync-test-${tag}-${newId()}`;
  createdEndpoints.push(endpoint);
  await db.insert(pushSubscriptions).values({
    id: newId(),
    userId,
    endpoint,
    p256dh: `p256dh-${tag}`,
    auth: `auth-${tag}`,
    createdAt: now,
    lastSeenAt: now,
  });
  return endpoint;
}

describe("cross-device sync", () => {
  beforeEach(() => {
    process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY = "BG_wO5SSQc4drdQ1GeaWDgqFtBppoFwygQOqK84VlMoWPE91OlW_AdxT9sCwx-7ni0DG_30lqW4igrmJzvccFEo";
    process.env.VAPID_PRIVATE_KEY = "AQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQE";
    process.env.VAPID_SUBJECT = "mailto:test@example.test";
    process.env.TWILIO_LIVE_SEND_ENABLED = "false";
    process.env.ALLOW_MOCK_SEND = "true";
    resetEnvCache();
    mockSmsProvider.reset();
    setSmsProviderForTests(mockSmsProvider);
    vi.mocked(sendNotification).mockClear();
  });

  afterAll(async () => {
    // Leave no trace for other files: no subs, no VAPID config.
    if (createdEndpoints.length > 0) {
      const db = await getDb();
      await db.delete(pushSubscriptions).where(inArray(pushSubscriptions.endpoint, createdEndpoints));
    }
    delete process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY;
    delete process.env.VAPID_PRIVATE_KEY;
    delete process.env.VAPID_SUBJECT;
    resetEnvCache();
  });

  it("notifies the other operator's device when a reply is sent, not the sender's", async () => {
    const conversationId = await seedConversation();
    const senderEndpoint = await seedSub(sender.id, "sender");
    const otherEndpoint = await seedSub(other.id, "other");

    await notifyOutbound({
      businessId: DETAILING_BUSINESS_ID,
      businessSlug: DETAILING_SLUG,
      conversationId,
      sentByUserId: sender.id,
      sentByName: sender.name,
      phone: "+16045550000",
    });

    const calls = vi.mocked(sendNotification).mock.calls;
    expect(calls).toHaveLength(1);
    const [target, payloadRaw] = calls[0] as unknown as [{ endpoint: string }, string];
    expect(target.endpoint).toBe(otherEndpoint);
    expect(target.endpoint).not.toBe(senderEndpoint);
    const payload = JSON.parse(payloadRaw) as Record<string, unknown>;
    expect(payload.kind).toBe("outbound");
    expect(payload.conversationId).toBe(conversationId);
    expect(payload.url).toBe(`/w/${DETAILING_SLUG}/c/${conversationId}`);
    expect(payload.body).toBe("New reply from a teammate");
  });

  it("stays silent when only the sender has a subscribed device", async () => {
    const db = await getDb();
    await db.delete(pushSubscriptions);
    const conversationId = await seedConversation();
    await seedSub(sender.id, "solo");

    await notifyOutbound({
      businessId: DETAILING_BUSINESS_ID,
      businessSlug: DETAILING_SLUG,
      conversationId,
      sentByUserId: sender.id,
      sentByName: sender.name,
      phone: "+16045550000",
    });

    expect(vi.mocked(sendNotification).mock.calls).toHaveLength(0);
  });

  it("an accepted send fans out to the other device end to end", async () => {
    const conversationId = await seedConversation("Riley");
    await seedSub(sender.id, "e2e-sender");
    const otherEndpoint = await seedSub(other.id, "e2e-other");

    const result = await sendOutboundSms({ businessId: DETAILING_BUSINESS_ID, businessSlug: DETAILING_SLUG,
      user: sender,
      conversationId,
      body: "On our way.",
      clientRequestId: crypto.randomUUID(),
    });
    expect(result.ok).toBe(true);

    const calls = vi.mocked(sendNotification).mock.calls;
    const otherCalls = calls.filter(([target]) => (target as { endpoint: string }).endpoint === otherEndpoint);
    expect(otherCalls).toHaveLength(1);
    const payload = JSON.parse(otherCalls[0][1] as string) as Record<string, unknown>;
    expect(payload.body).toBe("New reply from a teammate");
    const senderCalls = calls.filter(([target]) => (target as { endpoint: string }).endpoint.includes("e2e-sender"));
    expect(senderCalls).toHaveLength(0);
  });
});
