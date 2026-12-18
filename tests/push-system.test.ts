import { beforeEach, afterAll, describe, expect, it, vi } from "vitest";
import { sendNotification } from "web-push";
import { and, eq } from "drizzle-orm";
import { businessMemberships, conversations, pushSubscriptions, userWorkspacePreferences } from "@/db/schema";
import { getDb } from "@/lib/db";
import { newId } from "@/lib/crypto";
import { resetEnvCache } from "@/lib/env";
import { handleInboundSms } from "@/lib/messages/inbound";
import { globalUnreadCount, markRead } from "@/lib/messages/queries";
import { savePushSubscription, deletePushSubscription } from "@/lib/push/notify";
import { DETAILING_BUSINESS_ID, WORKS_BUSINESS_ID } from "@/lib/business/ids";
import { subscriptionSchema } from "@/lib/push/registration";

vi.mock("web-push", () => ({ setVapidDetails: vi.fn(), sendNotification: vi.fn(async () => ({})) }));
const user = "user-alex";
const delivery = vi.mocked(sendNotification);
async function sub(tag: string, userId = user) {
  const endpoint = `https://web.push.apple.com/${tag}-${newId()}`;
  await savePushSubscription({ userId, endpoint, p256dh: "synthetic-key", auth: "synthetic-auth" });
  return endpoint;
}
async function incoming(businessId: string, schedule?: (work: () => Promise<void>) => void) {
  return handleInboundSms({ MessageSid: `SM${newId()}`, To: businessId === WORKS_BUSINESS_ID ? "+19025550102" : "+19025550101",
    From: `+1902555${String(Math.floor(Math.random()*9000)+1000)}`, Body: "Private synthetic body" }, schedule);
}

describe("multi-workspace push delivery", () => {
  beforeEach(async () => {
    process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY = "BG_wO5SSQc4drdQ1GeaWDgqFtBppoFwygQOqK84VlMoWPE91OlW_AdxT9sCwx-7ni0DG_30lqW4igrmJzvccFEo";
    process.env.VAPID_PRIVATE_KEY = "AQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQE";
    process.env.VAPID_SUBJECT = "mailto:test@example.test";
    resetEnvCache(); delivery.mockReset(); delivery.mockResolvedValue({} as never);
    const db = await getDb(); await db.delete(pushSubscriptions);
    await db.update(businessMemberships).set({ status: "active" }).where(eq(businessMemberships.userId, user));
  });
  afterAll(() => { delete process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY; delete process.env.VAPID_PRIVATE_KEY; delete process.env.VAPID_SUBJECT; resetEnvCache(); });

  it.each([
    [WORKS_BUSINESS_ID, DETAILING_BUSINESS_ID, "Demo Works"],
    [DETAILING_BUSINESS_ID, WORKS_BUSINESS_ID, "Demo Detailing"],
  ])("delivers inbound %s while another business is selected", async (businessId, selectedId, name) => {
    const db = await getDb();
    await db.insert(userWorkspacePreferences).values({ userId: user, lastBusinessId: selectedId, updatedAt: new Date() })
      .onConflictDoUpdate({ target: userWorkspacePreferences.userId, set: { lastBusinessId: selectedId } });
    const endpoint = await sub("iphone");
    const result = await incoming(businessId);
    expect(result.stored).toBe(true); expect(delivery).toHaveBeenCalledTimes(1);
    expect(delivery.mock.calls[0][0].endpoint).toBe(endpoint);
    const payload = JSON.parse(delivery.mock.calls[0][1] as string);
    expect(payload.title).toBe(`${name}, New Message`);
    expect(payload.body).toBe("New message"); expect(payload.body).not.toContain("Private synthetic body"); expect(payload.body).not.toContain("Sam");
    expect(payload.url).toContain(`/c/${result.conversationId}`);
    expect(payload.unreadCount).toBe(await globalUnreadCount(user));
  });

  it("notifies multiple devices once and atomically rebinds a device on account switch", async () => {
    const endpoint = await sub("iphone"); await sub("ipad");
    await savePushSubscription({ userId: "user-sam", endpoint, p256dh: "synthetic-key", auth: "synthetic-auth" });
    await savePushSubscription({ userId: "user-sam", endpoint, p256dh: "synthetic-key", auth: "synthetic-auth" });
    await incoming(WORKS_BUSINESS_ID); expect(delivery).toHaveBeenCalledTimes(2);
    const db = await getDb(); const rows = await db.select().from(pushSubscriptions);
    expect(rows).toHaveLength(2); expect(rows.find((r) => r.endpoint === endpoint)?.userId).toBe("user-sam");
    await expect(savePushSubscription({ userId: user, endpoint, p256dh: "wrong-key", auth: "wrong-auth" })).rejects.toMatchObject({ status: 409 });
    await deletePushSubscription(endpoint, user);
    expect((await db.select().from(pushSubscriptions))).toHaveLength(2);
  });

  it("excludes revoked members, including revocation after persistence before dispatch", async () => {
    await sub("revoked"); const tasks: Array<() => Promise<void>> = [];
    await incoming(WORKS_BUSINESS_ID, (work) => tasks.push(work));
    const db = await getDb(); await db.update(businessMemberships).set({ status: "revoked" })
      .where(and(eq(businessMemberships.userId, user), eq(businessMemberships.businessId, WORKS_BUSINESS_ID)));
    await tasks[0](); expect(delivery).not.toHaveBeenCalled();
  });

  it("defers delivery until after persistence and ignores duplicate webhooks", async () => {
    await sub("deferred"); const tasks: Array<() => Promise<void>> = [];
    const params = { MessageSid: `SM${newId()}`, To: "+19025550101", From: "+19025558901", Body: "synthetic" };
    const result = await handleInboundSms(params, (work) => tasks.push(work));
    expect(result.stored).toBe(true); expect(delivery).not.toHaveBeenCalled();
    expect((await handleInboundSms(params, (work) => tasks.push(work))).duplicate).toBe(true);
    expect(tasks).toHaveLength(1); await tasks[0](); expect(delivery).toHaveBeenCalledTimes(1);
    expect(delivery.mock.calls[0][2]).toMatchObject({ timeout: 5000, TTL: 3600 });
  });

  it.each([404, 410])("removes permanently rejected endpoints (%s)", async (statusCode) => {
    await sub("expired"); delivery.mockRejectedValue({ statusCode });
    await incoming(DETAILING_BUSINESS_ID);
    expect(delivery).toHaveBeenCalledTimes(1);
    expect(await (await getDb()).select().from(pushSubscriptions)).toHaveLength(0);
  });

  it.each([503, 429, undefined])("bounds transient retries (%s) and retains valid registration", async (statusCode) => {
    await sub("temporary"); delivery.mockRejectedValueOnce({ statusCode }).mockResolvedValueOnce({} as never);
    await incoming(DETAILING_BUSINESS_ID); expect(delivery).toHaveBeenCalledTimes(2);
    expect(await (await getDb()).select().from(pushSubscriptions)).toHaveLength(1);
  });

  it("does not retry authorization failures or ignore provider backoff", async () => {
    await sub("config"); delivery.mockRejectedValue({ statusCode: 403 });
    await incoming(DETAILING_BUSINESS_ID); expect(delivery).toHaveBeenCalledTimes(1);
    delivery.mockClear(); delivery.mockRejectedValue({ statusCode: 429, headers: { "retry-after": "60" } });
    await incoming(DETAILING_BUSINESS_ID); expect(delivery).toHaveBeenCalledTimes(1);
  });

  it("counts unread across businesses, and removes revoked-business unread", async () => {
    const db = await getDb(); const works = await incoming(WORKS_BUSINESS_ID); await incoming(DETAILING_BUSINESS_ID);
    const before = await globalUnreadCount(user);
    const [c] = await db.select().from(conversations).where(eq(conversations.id, works.conversationId!));
    await markRead(user, WORKS_BUSINESS_ID, c.id, c.lastMessageAt);
    expect(await globalUnreadCount(user)).toBe(before - 1);
    await db.update(businessMemberships).set({ status: "revoked" }).where(and(eq(businessMemberships.userId, user), eq(businessMemberships.businessId, DETAILING_BUSINESS_ID)));
    expect(await globalUnreadCount(user)).toBeLessThan(before - 1);
  });

  it("rejects arbitrary endpoints and malformed encryption keys", () => {
    const keys = { p256dh: Buffer.alloc(65).toString("base64url"), auth: Buffer.alloc(16).toString("base64url") };
    expect(subscriptionSchema.safeParse({ endpoint: "https://web.push.apple.com/test", keys }).success).toBe(true);
    for (const endpoint of ["http://localhost/test", "https://127.0.0.1/test", "https://web.push.apple.com.evil.test/test", "https://user@web.push.apple.com/test"]) {
      expect(subscriptionSchema.safeParse({ endpoint, keys }).success).toBe(false);
    }
    expect(subscriptionSchema.safeParse({ endpoint: "https://web.push.apple.com/test", keys: { p256dh: "bad", auth: "bad" } }).success).toBe(false);
  });
});
