import { beforeEach, describe, expect, it, vi } from "vitest";
import { and, eq } from "drizzle-orm";
import { businessMemberships, conversations, messages } from "@/db/schema";
import {
  DETAILING_BUSINESS_ID,
  DETAILING_PHONE_E164,
  DETAILING_SLUG,
  WORKS_BUSINESS_ID,
  WORKS_PHONE_E164,
  WORKS_SLUG,
} from "@/lib/business/ids";
import {
  getOperatorVoiceProfile,
  provisionUserAccess,
  requireBusinessMembership,
} from "@/lib/business/access";
import { newId } from "@/lib/crypto";
import { getDb } from "@/lib/db";
import { resetEnvCache } from "@/lib/env";
import { handleInboundSms } from "@/lib/messages/inbound";
import { listInbox } from "@/lib/messages/queries";
import { sendOutboundSms } from "@/lib/messages/send";
import { mockSmsProvider } from "@/lib/twilio/mock-provider";
import { setSmsProviderForTests } from "@/lib/twilio/provider";
import { setCellularCallProviderForTests, startCellularCall } from "@/lib/voice/cellular";
import { mintVoiceToken } from "@/lib/voice/token";

vi.mock("@/lib/auth/session", () => ({
  requireAllowlistedUser: async () => ({ id: "user-jordan", email: "jordan@example.com", name: "Jordan" }),
}));

const ORIGIN = "http://127.0.0.1:3000";

const alexUser = { id: "user-alex", email: "alex@example.test", name: "Alex" };
const samUser = { id: "user-sam", email: "sam@example.test", name: "Sam" };
const alex = { id: "user-jordan", email: "jordan@example.com", name: "Jordan" };

async function ensureJordan() {
  const db = await getDb();
  const now = new Date();
  await db
    .insert(businessMemberships)
    .values({
      id: newId(),
      businessId: WORKS_BUSINESS_ID,
      userId: alex.id,
      role: "sales",
      status: "active",
      createdAt: now,
      updatedAt: now,
    })
    .onConflictDoNothing();
  await db
    .insert(businessMemberships)
    .values({
      id: "30000000-0000-4000-8000-000000000099",
      businessId: WORKS_BUSINESS_ID,
      userId: alex.id,
      role: "sales",
      status: "active",
      createdAt: now,
      updatedAt: now,
    })
    .onConflictDoNothing();
}

async function seedContact(businessId: string, phone: string, name: string) {
  const db = await getDb();
  const id = newId();
  const now = new Date();
  await db.insert(conversations).values({
    id,
    businessId,
    remotePhoneE164: phone,
    displayName: name,
    createdAt: now,
    updatedAt: now,
  });
  await db.insert(messages).values({
    id: newId(),
    businessId,
    conversationId: id,
    direction: "inbound",
    body: `${name} hello`,
    providerStatus: "received",
    createdAt: now,
  });
  return id;
}

beforeEach(async () => {
  process.env.TWILIO_VOICE_ENABLED = "true";
  process.env.TWILIO_LIVE_SEND_ENABLED = "false";
  process.env.ALLOW_MOCK_SEND = "true";
  resetEnvCache();
  mockSmsProvider.reset();
  setSmsProviderForTests(mockSmsProvider);
  await ensureJordan();
  setCellularCallProviderForTests({
    async createOperatorLeg(input) {
      created.push(input);
      return { sid: `CA${newId().replace(/-/g, "").slice(0, 32)}` };
    },
    async completeCall() {},
  });
});

const created: Array<{ to: string; from: string; twiml: string }> = [];

describe("workspace membership", () => {
  it("lets Jordan read Works and refuses Detailing", async () => {
    await seedContact(WORKS_BUSINESS_ID, "+19025551111", "Works Lead");
    await seedContact(DETAILING_BUSINESS_ID, "+19025552222", "Detailing Client");
    const works = await listInbox({ businessId: WORKS_BUSINESS_ID, userId: alex.id });
    expect(works.map((item) => item.displayName)).toContain("Works Lead");
    expect(works.map((item) => item.displayName)).not.toContain("Detailing Client");
    await expect(requireBusinessMembership({ userId: alex.id, slug: WORKS_SLUG })).resolves.toMatchObject({
      business: { slug: WORKS_SLUG },
    });
    await expect(requireBusinessMembership({ userId: alex.id, businessId: DETAILING_BUSINESS_ID })).rejects.toMatchObject({
      status: 403,
    });
  });

  it("claims Alex and Sam into both businesses and Jordan into Works only", async () => {
    await provisionUserAccess({ id: "auth-alex", email: "alex@example.com" });
    await provisionUserAccess({ id: "auth-sam", email: "sam@example.com" });
    await provisionUserAccess({ id: "auth-jordan", email: "jordan@example.com" });
    await expect(requireBusinessMembership({ userId: "auth-alex", slug: DETAILING_SLUG })).resolves.toMatchObject({
      business: { slug: DETAILING_SLUG },
    });
    await expect(requireBusinessMembership({ userId: "auth-alex", slug: WORKS_SLUG })).resolves.toMatchObject({
      business: { slug: WORKS_SLUG },
    });
    await expect(requireBusinessMembership({ userId: "auth-sam", slug: WORKS_SLUG })).resolves.toBeTruthy();
    await expect(requireBusinessMembership({ userId: "auth-jordan", slug: WORKS_SLUG })).resolves.toMatchObject({
      business: { slug: WORKS_SLUG },
    });
    await expect(requireBusinessMembership({ userId: "auth-jordan", slug: DETAILING_SLUG })).rejects.toMatchObject({ status: 403 });
  });

  it("imports a callback when the env key casing does not match the login email", async () => {
    process.env.VOICE_OPERATOR_CALLBACKS = JSON.stringify({
      "Jordan@example.com": "+19025550333",
    });
    resetEnvCache();
    await provisionUserAccess({ id: "auth-jordan-gmail", email: "jordan@example.com" });
    expect((await getOperatorVoiceProfile("auth-jordan-gmail"))?.callbackPhoneE164).toBe("+19025550333");
  });
});

describe("same phone in two businesses", () => {
  it("keeps separate contacts and conversations", async () => {
    const phone = "+19025551234";
    const detailing = await seedContact(DETAILING_BUSINESS_ID, phone, "John");
    const works = await seedContact(WORKS_BUSINESS_ID, phone, "John");
    expect(detailing).not.toBe(works);
    const db = await getDb();
    const rows = await db.select().from(conversations).where(eq(conversations.remotePhoneE164, phone));
    expect(rows).toHaveLength(2);
    expect(new Set(rows.map((row) => row.businessId))).toEqual(new Set([DETAILING_BUSINESS_ID, WORKS_BUSINESS_ID]));
  });
});

describe("calling identity is split between user and workspace", () => {
  it("uses the operator callback and the workspace caller id", async () => {
    const detailingId = await seedContact(DETAILING_BUSINESS_ID, "+19025550177", "Detail");
    const worksId = await seedContact(WORKS_BUSINESS_ID, "+19025550178", "Works");
    created.length = 0;
    const alexWorks = await startCellularCall({
      user: alex,
      businessId: WORKS_BUSINESS_ID,
      conversationId: worksId,
      clientCallId: crypto.randomUUID(),
    });
    expect(alexWorks.ok).toBe(false);
    await dbProfile(alex.id, "+19025550333");
    created.length = 0;
    const placed = await startCellularCall({
      user: alex,
      businessId: WORKS_BUSINESS_ID,
      conversationId: worksId,
      clientCallId: crypto.randomUUID(),
    });
    expect(placed.ok).toBe(true);
    expect(created[0]?.to).toBe("+19025550333");
    expect(created[0]?.from).toBe(WORKS_PHONE_E164);
    expect(created[0]?.twiml).toContain(`callerId="${WORKS_PHONE_E164}"`);

    created.length = 0;
    const alexWorksCall = await startCellularCall({
      user: alexUser,
      businessId: WORKS_BUSINESS_ID,
      conversationId: worksId,
      clientCallId: crypto.randomUUID(),
    });
    expect(alexWorksCall.ok).toBe(true);
    expect(created[0]?.to).toBe("+19025550111");
    expect(created[0]?.from).toBe(WORKS_PHONE_E164);

    created.length = 0;
    const alexDetailCall = await startCellularCall({
      user: alexUser,
      businessId: DETAILING_BUSINESS_ID,
      conversationId: detailingId,
      clientCallId: crypto.randomUUID(),
    });
    expect(alexDetailCall.ok).toBe(true);
    expect(created[0]?.to).toBe("+19025550111");
    expect(created[0]?.from).toBe(DETAILING_PHONE_E164);

    const cross = await startCellularCall({
      user: alexUser,
      businessId: WORKS_BUSINESS_ID,
      conversationId: detailingId,
      clientCallId: crypto.randomUUID(),
    });
    expect(cross.ok).toBe(false);
    if (!cross.ok) expect(cross.status).toBe(404);
  });

  it("ignores browser callback and caller id fields", async () => {
    const worksId = await seedContact(WORKS_BUSINESS_ID, "+19025550109", "Works");
    await dbProfile(alex.id, "+19025550333");
    created.length = 0;
    const response = await (
      await import("@/app/api/voice/cellular/route")
    ).POST(
      new Request(`${ORIGIN}/api/voice/cellular?business=${WORKS_SLUG}`, {
        method: "POST",
        headers: { origin: ORIGIN, "content-type": "application/json" },
        body: JSON.stringify({
          conversationId: worksId,
          clientCallId: crypto.randomUUID(),
          callbackPhone: "+19025559999",
          callerId: "+19025559999",
          to: "+19025559999",
        }),
      }),
    );
    expect(response.status).toBe(200);
    expect(created[0]?.to).toBe("+19025550333");
    expect(created[0]?.from).toBe(WORKS_PHONE_E164);
    expect(created[0]?.twiml).not.toContain("+19025559999");
    const json = JSON.stringify(await response.json());
    expect(json).not.toContain("+19025550333");
  });

  it("mints browser calls with the workspace caller id stored on the call", async () => {
    const worksId = await seedContact(WORKS_BUSINESS_ID, "+19025550108", "Works");
    const detailingId = await seedContact(DETAILING_BUSINESS_ID, "+19025550107", "Detail");
    const works = await mintVoiceToken({
      user: samUser,
      businessId: WORKS_BUSINESS_ID,
      conversationId: worksId,
      clientCallId: crypto.randomUUID(),
    });
    const detailing = await mintVoiceToken({
      user: samUser,
      businessId: DETAILING_BUSINESS_ID,
      conversationId: detailingId,
      clientCallId: crypto.randomUUID(),
    });
    expect(works.ok && detailing.ok).toBe(true);
    const db = await getDb();
    const rows = await db.select().from(conversations);
    expect(rows.length).toBeGreaterThan(0);
    const { calls } = await import("@/db/schema");
    const callRows = await db.select().from(calls).where(eq(calls.conversationId, worksId));
    expect(callRows[0]?.callerIdE164).toBe(WORKS_PHONE_E164);
    const detailRows = await db.select().from(calls).where(eq(calls.conversationId, detailingId));
    expect(detailRows[0]?.callerIdE164).toBe(DETAILING_PHONE_E164);
  });
});

describe("sms routing", () => {
  it("routes inbound messages by the destination business number", async () => {
    const phone = "+19025557777";
    await handleInboundSms({ From: phone, To: DETAILING_PHONE_E164, Body: "detailing hi", MessageSid: "SMDETAIL1" });
    await handleInboundSms({ From: phone, To: WORKS_PHONE_E164, Body: "works hi", MessageSid: "SMWORKS1" });
    await handleInboundSms({ From: phone, To: DETAILING_PHONE_E164, Body: "detailing hi", MessageSid: "SMDETAIL1" });
    const db = await getDb();
    const rows = await db
      .select({ businessId: conversations.businessId, body: messages.body })
      .from(messages)
      .innerJoin(conversations, eq(conversations.id, messages.conversationId))
      .where(and(eq(messages.twilioSid, "SMDETAIL1")));
    expect(rows).toHaveLength(1);
    expect(rows[0]?.businessId).toBe(DETAILING_BUSINESS_ID);
    const works = await db
      .select({ businessId: conversations.businessId })
      .from(messages)
      .innerJoin(conversations, eq(conversations.id, messages.conversationId))
      .where(eq(messages.twilioSid, "SMWORKS1"));
    expect(works[0]?.businessId).toBe(WORKS_BUSINESS_ID);
    const convos = await db.select().from(conversations).where(eq(conversations.remotePhoneE164, phone));
    expect(convos).toHaveLength(2);
  });

  it("sends outbound SMS from the conversation's business number", async () => {
    process.env.TWILIO_LIVE_SEND_ENABLED = "false";
    process.env.ALLOW_MOCK_SEND = "true";
    resetEnvCache();
    const worksId = await seedContact(WORKS_BUSINESS_ID, "+19025550110", "Works");
    const detailingId = await seedContact(DETAILING_BUSINESS_ID, "+19025550111", "Detail");
    await sendOutboundSms({
      user: alexUser,
      businessId: WORKS_BUSINESS_ID,
      businessSlug: WORKS_SLUG,
      conversationId: worksId,
      body: "from works",
      clientRequestId: crypto.randomUUID(),
    });
    await sendOutboundSms({
      user: alexUser,
      businessId: DETAILING_BUSINESS_ID,
      businessSlug: DETAILING_SLUG,
      conversationId: detailingId,
      body: "from detailing",
      clientRequestId: crypto.randomUUID(),
    });
    expect(mockSmsProvider.sends.map((item) => item.from)).toEqual([WORKS_PHONE_E164, DETAILING_PHONE_E164]);
  });
});

async function dbProfile(userId: string, phone: string) {
  const { operatorVoiceProfiles } = await import("@/db/schema");
  const db = await getDb();
  const now = new Date();
  await db
    .insert(operatorVoiceProfiles)
    .values({
      userId,
      callbackPhoneE164: phone,
      cellularCallingEnabled: true,
      createdAt: now,
      updatedAt: now,
    })
    .onConflictDoNothing();
  await db
    .update(operatorVoiceProfiles)
    .set({ callbackPhoneE164: phone, cellularCallingEnabled: true, updatedAt: now })
    .where(eq(operatorVoiceProfiles.userId, userId));
  expect((await getOperatorVoiceProfile(userId))?.callbackPhoneE164).toBe(phone);
}
