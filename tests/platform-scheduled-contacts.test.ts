import { beforeEach, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { contacts, messages, scheduledMessages } from "@/db/schema";
import { createConversationNote, listConversationNotes } from "@/lib/messages/collaboration";
import { createScheduledMessage, cancelScheduledMessage, processDueScheduledMessages, isValidCronSecret, listScheduledMessages } from "@/lib/jobs/scheduled";
import { createContact, listContacts, updateContact } from "@/lib/contacts/service";
import { exportCsv } from "@/lib/export/service";
import { getUsage } from "@/lib/usage/service";
import { DETAILING_BUSINESS_ID, DETAILING_SLUG } from "@/lib/business/ids";
import { getDb } from "@/lib/db";
import { resetEnvCache } from "@/lib/env";
import { GET as cronTickGet } from "@/app/api/cron/tick/route";
import { mockSmsProvider } from "@/lib/twilio/mock-provider";
import { setSmsProviderForTests } from "@/lib/twilio/provider";
import { createConversationForOutbound } from "@/lib/messages/send";

const user = { id: "user-alex", email: "alex@example.test", name: "Alex" };

async function freshConversation() {
  process.env.ALLOW_NEW_OUTBOUND = "true";
  resetEnvCache();
  const phone = `+1902555${String(Math.floor(Math.random() * 9000) + 1000)}`;
  return createConversationForOutbound(DETAILING_BUSINESS_ID, phone);
}

beforeEach(() => {
  mockSmsProvider.reset();
  setSmsProviderForTests(mockSmsProvider);
  process.env.ALLOW_MOCK_SEND = "true";
  process.env.OBP_CRON_SECRET = "test-cron-secret-0123456789";
  resetEnvCache();
});

describe("scheduled messages", () => {
  it("schedules, processes due sends exactly once, and cannot cancel after sending", async () => {
    const conversation = await freshConversation();
    const row = await createScheduledMessage({
      user,
      businessId: DETAILING_BUSINESS_ID,
      businessSlug: DETAILING_SLUG,
      conversationId: conversation.id,
      body: "Scheduled hello",
      scheduledFor: new Date(Date.now() + 60_000),
    });
    // Simulate time passing: move the due time into the past.
    const db = await getDb();
    await db.update(scheduledMessages).set({ scheduledFor: new Date(Date.now() - 1000) }).where(eq(scheduledMessages.id, row.id));
    expect(row.status).toBe("pending");

    const first = await processDueScheduledMessages(10);
    expect(first.sent).toBeGreaterThanOrEqual(1);
    const sendsAfterFirst = mockSmsProvider.sends.length;
    expect(sendsAfterFirst).toBeGreaterThanOrEqual(1);

    const second = await processDueScheduledMessages(10);
    expect(second.processed).toBe(0);
    expect(mockSmsProvider.sends.length).toBe(sendsAfterFirst);

    const listed = await listScheduledMessages(DETAILING_BUSINESS_ID, conversation.id);
    expect(listed.find((i) => i.id === row.id)?.status).toBe("sent");

    await expect(cancelScheduledMessage({ businessId: DETAILING_BUSINESS_ID, id: row.id, userId: user.id }))
      .rejects.toMatchObject({ code: "NOT_CANCELLABLE" });
  });

  it("cancels a future scheduled message so it never sends", async () => {
    const conversation = await freshConversation();
    const row = await createScheduledMessage({
      user,
      businessId: DETAILING_BUSINESS_ID,
      businessSlug: DETAILING_SLUG,
      conversationId: conversation.id,
      body: "Future hello",
      scheduledFor: new Date(Date.now() + 60_000),
    });
    await cancelScheduledMessage({ businessId: DETAILING_BUSINESS_ID, id: row.id, userId: user.id });
    const result = await processDueScheduledMessages(10);
    expect(result.processed).toBe(0);
    expect(mockSmsProvider.sends.some((s) => s.body === "Future hello")).toBe(false);
  });

  it("cron tick GET (Vercel Cron shape) requires the secret and runs the processor", async () => {
    process.env.CRON_SECRET = "test-cron-secret-0123456789";
    resetEnvCache();
    try {
      const denied = await cronTickGet(new Request("http://localhost/api/cron/tick"));
      expect(denied.status).toBe(401);
      const allowed = await cronTickGet(
        new Request("http://localhost/api/cron/tick", { headers: { authorization: "Bearer test-cron-secret-0123456789" } }),
      );
      expect(allowed.status).toBe(200);
      expect(await allowed.json()).toMatchObject({ ok: true });
    } finally {
      delete process.env.CRON_SECRET;
      resetEnvCache();
    }
  });

  it("validates the cron secret", () => {
    expect(isValidCronSecret("test-cron-secret-0123456789")).toBe(true);
    expect(isValidCronSecret("nope")).toBe(false);
    expect(isValidCronSecret(null)).toBe(false);
    expect(isValidCronSecret(undefined)).toBe(false);
  });
});

describe("contacts", () => {
  it("creates, de-duplicates, searches, and updates contacts", async () => {
    const phone = `+1902555${String(Math.floor(Math.random() * 9000) + 1000)}`;
    const contact = await createContact({
      businessId: DETAILING_BUSINESS_ID,
      phoneE164: phone,
      displayName: "Jamie Example",
      email: "jamie@example.com",
      tags: ["vip"],
    });
    expect(contact.displayName).toBe("Jamie Example");
    await expect(createContact({ businessId: DETAILING_BUSINESS_ID, phoneE164: phone }))
      .rejects.toMatchObject({ code: "DUPLICATE_CONTACT" });

    const found = await listContacts({ businessId: DETAILING_BUSINESS_ID, query: "Jamie" });
    expect(found.contacts.some((c) => c.id === contact.id)).toBe(true);

    const updated = await updateContact({
      businessId: DETAILING_BUSINESS_ID,
      contactId: contact.id,
      company: "Example Co",
      tags: ["vip", "spring"],
    });
    expect(updated.company).toBe("Example Co");
    expect(updated.tags).toEqual(["vip", "spring"]);

    const db = await getDb();
    const [row] = await db.select().from(contacts).where(eq(contacts.id, contact.id));
    expect(row?.businessId).toBe(DETAILING_BUSINESS_ID);
  });

  it("adds a new outbound conversation recipient to Contacts", async () => {
    const conversation = await freshConversation();
    const listed = await listContacts({ businessId: DETAILING_BUSINESS_ID, query: conversation.remotePhoneE164.slice(-4) });
    expect(listed.contacts.some((contact) => contact.phoneE164 === conversation.remotePhoneE164)).toBe(true);
  });
});

describe("internal notes stay internal", () => {
  it("stores notes without creating any customer message", async () => {
    const conversation = await freshConversation();
    const db = await getDb();
    const before = await db.select({ id: messages.id }).from(messages).where(eq(messages.conversationId, conversation.id));

    const note = await createConversationNote({
      businessId: DETAILING_BUSINESS_ID,
      conversationId: conversation.id,
      author: { id: user.id, name: user.name },
      body: "Customer asked about Saturday. Internal only.",
      mentions: ["user-sam"],
    });
    expect(note.body).toContain("Internal only");

    const after = await db.select({ id: messages.id }).from(messages).where(eq(messages.conversationId, conversation.id));
    expect(after).toHaveLength(before.length);
    expect(mockSmsProvider.sends).toHaveLength(0);

    const notes = await listConversationNotes(DETAILING_BUSINESS_ID, conversation.id);
    expect(notes).toHaveLength(1);
    expect(notes[0].mentions).toEqual(["user-sam"]);
  });
});

describe("usage and export", () => {
  it("reports database counts without inventing charges", async () => {
    const usage = await getUsage(DETAILING_BUSINESS_ID, 30);
    expect(usage.periodDays).toBe(30);
    expect(typeof usage.messages.inbound).toBe("number");
    expect(usage.note).toContain("provider");
  });

  it("exports contacts/messages/calls CSV without secrets", async () => {
    const phone = `+1902555${String(Math.floor(Math.random() * 9000) + 1000)}`;
    await createContact({ businessId: DETAILING_BUSINESS_ID, phoneE164: phone, displayName: "Export Person" });
    const contactsCsv = await exportCsv(DETAILING_BUSINESS_ID, "contacts");
    expect(contactsCsv.csv.startsWith("phone_e164,display_name")).toBe(true);
    expect(contactsCsv.csv).toContain("Export Person");
    expect(contactsCsv.csv).not.toContain("test_auth_token");
    const messagesCsv = await exportCsv(DETAILING_BUSINESS_ID, "messages");
    expect(messagesCsv.csv.startsWith("created_at,direction,remote_phone_e164")).toBe(true);
    const callsCsv = await exportCsv(DETAILING_BUSINESS_ID, "calls");
    expect(callsCsv.csv.startsWith("created_at,direction,status")).toBe(true);
  });
});
