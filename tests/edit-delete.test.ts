import { beforeEach, describe, expect, it } from "vitest";
import { DETAILING_BUSINESS_ID, DETAILING_SLUG } from "@/lib/business/ids";
import { approveCampaign, createCampaign, deleteCampaign, getCampaignOrThrow, importRecipients, invalidateApproval, sendBackToDraft, submitForReview, updateCampaignDraft } from "@/lib/campaigns/service";
import { cancelCampaign } from "@/lib/campaigns/sender";
import { campaignRecipients } from "@/db/schema";
import { buildCsv, seedCampaign } from "./campaign-helpers";
import { addBusinessPhone, listBusinessPhones, removeBusinessPhone } from "@/lib/business/settings";
import { createContact, deleteContact, listContacts, updateContact } from "@/lib/contacts/service";
import { createScheduledMessage, cancelScheduledMessage, updateScheduledMessage, claimScheduledMessage, processDueScheduledMessages, recoverStrandedScheduledMessages } from "@/lib/jobs/scheduled";
import { scheduledMessages, messages } from "@/db/schema";
import { eq } from "drizzle-orm";
import { getDb } from "@/lib/db";
import { sendOutboundSms } from "@/lib/messages/send";
import { mockSmsProvider } from "@/lib/twilio/mock-provider";
import { setSmsProviderForTests } from "@/lib/twilio/provider";
import { createConversationNote, createSavedReply, deleteConversationNote, listConversationNotes, updateSavedReply } from "@/lib/messages/collaboration";
import { createConversationForOutbound } from "@/lib/messages/send";
import { resetEnvCache } from "@/lib/env";
import { ACTOR, APPROVER, freshPhone, seedCampaignWithImport, validRow } from "./campaign-helpers";

const OWNER = { id: "user-owner", email: "owner@example.test" };

function future(minutes: number) {
  return new Date(Date.now() + minutes * 60_000);
}

beforeEach(() => {
  mockSmsProvider.reset();
  setSmsProviderForTests(mockSmsProvider);
  process.env.ALLOW_NEW_OUTBOUND = "true";
  process.env.ALLOW_MOCK_SEND = "true";
  resetEnvCache();
});

async function freshConversation() {
  return createConversationForOutbound(DETAILING_BUSINESS_ID, freshPhone());
}

describe("contacts edit and delete", () => {
  it("updates every editable field and deletes the contact", async () => {
    const phone = freshPhone();
    const created = await createContact({
      businessId: DETAILING_BUSINESS_ID,
      phoneE164: phone,
      displayName: "Old Name",
      tags: ["before"],
      notes: "before notes",
    });
    const updated = await updateContact({
      businessId: DETAILING_BUSINESS_ID,
      contactId: created.id,
      displayName: "New Name",
      company: "New Co",
      email: "new@example.test",
      tags: ["after", "vip"],
      notes: "after notes",
    });
    expect(updated.displayName).toBe("New Name");
    expect(updated.company).toBe("New Co");
    expect(updated.email).toBe("new@example.test");
    expect(updated.tags).toEqual(["after", "vip"]);
    expect(updated.notes).toBe("after notes");

    await deleteContact({ businessId: DETAILING_BUSINESS_ID, contactId: created.id });
    const found = await listContacts({ businessId: DETAILING_BUSINESS_ID, query: "New Name" });
    expect(found.contacts.some((c) => c.id === created.id)).toBe(false);
  });
});

describe("saved reply update guards", () => {
  it("lets the owner update a personal reply and blocks other operators", async () => {
    const reply = await createSavedReply({
      businessId: DETAILING_BUSINESS_ID,
      userId: ACTOR.id,
      title: "Hours",
      body: "Open 9 to 5",
      shared: false,
    });
    const updated = await updateSavedReply({
      businessId: DETAILING_BUSINESS_ID,
      userId: ACTOR.id,
      id: reply.id,
      title: "Hours",
      body: "Open 9 to 6",
      shared: false,
      canManageShared: false,
    });
    expect(updated.body).toBe("Open 9 to 6");
    await expect(updateSavedReply({
      businessId: DETAILING_BUSINESS_ID,
      userId: APPROVER.id,
      id: reply.id,
      title: "Hours",
      body: "Hijacked",
      shared: false,
      canManageShared: true,
    })).rejects.toMatchObject({ status: 403 });
  });

  it("requires manage_team to edit a shared reply", async () => {
    const reply = await createSavedReply({
      businessId: DETAILING_BUSINESS_ID,
      userId: OWNER.id,
      title: "Greeting",
      body: "Hello",
      shared: true,
      canManageShared: true,
    });
    await expect(updateSavedReply({
      businessId: DETAILING_BUSINESS_ID,
      userId: ACTOR.id,
      id: reply.id,
      title: "Greeting",
      body: "Changed",
      shared: true,
      canManageShared: false,
    })).rejects.toMatchObject({ status: 403 });
    const updated = await updateSavedReply({
      businessId: DETAILING_BUSINESS_ID,
      userId: OWNER.id,
      id: reply.id,
      title: "Greeting",
      body: "Changed",
      shared: true,
      canManageShared: true,
    });
    expect(updated.body).toBe("Changed");
    expect(updated.shared).toBe(true);
  });
});

describe("internal note delete guards", () => {
  it("lets the author or a manager delete, and blocks other operators", async () => {
    const conversation = await freshConversation();
    const note = await createConversationNote({
      businessId: DETAILING_BUSINESS_ID,
      conversationId: conversation.id,
      author: { id: ACTOR.id, name: "Alex" },
      body: "Call back Thursday",
    });
    await expect(deleteConversationNote({
      businessId: DETAILING_BUSINESS_ID,
      conversationId: conversation.id,
      id: note.id,
      userId: APPROVER.id,
      canManageTeam: false,
    })).rejects.toMatchObject({ status: 403 });
    await deleteConversationNote({
      businessId: DETAILING_BUSINESS_ID,
      conversationId: conversation.id,
      id: note.id,
      userId: OWNER.id,
      canManageTeam: true,
    });
    const notes = await listConversationNotes(DETAILING_BUSINESS_ID, conversation.id);
    expect(notes.some((n) => n.id === note.id)).toBe(false);
  });
});

describe("scheduled message edit", () => {
  it("edits a pending message and rejects edits after cancel or in the past", async () => {
    const conversation = await freshConversation();
    const created = await createScheduledMessage({
      user: { id: ACTOR.id, email: ACTOR.email, name: "Alex" },
      businessId: DETAILING_BUSINESS_ID,
      businessSlug: DETAILING_SLUG,
      conversationId: conversation.id,
      body: "First version",
      scheduledFor: future(120),
    });
    const updated = await updateScheduledMessage({
      businessId: DETAILING_BUSINESS_ID,
      id: created.id,
      body: "Second version",
      scheduledFor: future(180),
    });
    expect(updated.body).toBe("Second version");

    await expect(updateScheduledMessage({
      businessId: DETAILING_BUSINESS_ID,
      id: created.id,
      body: "Too late",
      scheduledFor: new Date(Date.now() - 60_000),
    })).rejects.toMatchObject({ status: 400 });

    await cancelScheduledMessage({ businessId: DETAILING_BUSINESS_ID, id: created.id, userId: ACTOR.id });
    await expect(updateScheduledMessage({
      businessId: DETAILING_BUSINESS_ID,
      id: created.id,
      body: "Third version",
      scheduledFor: future(240),
    })).rejects.toMatchObject({ status: 409 });
  });
});

describe("campaign draft edit and delete", () => {
  it("edits draft details, then deletes the draft; approved campaigns are locked", async () => {
    const { id } = await createCampaign({
      businessId: DETAILING_BUSINESS_ID,
      name: "Spring Sale",
      brand: "Old Brand",
      bookingUrl: "https://example.test/old",
      offerExpiryDate: new Date(Date.now() + 400 * 86_400_000).toISOString().slice(0, 10),
      actor: ACTOR,
    });
    const updated = await updateCampaignDraft({
      id,
      businessId: DETAILING_BUSINESS_ID,
      actor: ACTOR,
      patch: { name: "Spring Sale v2", brand: "New Brand", bookingUrl: "https://example.test/new" },
    });
    expect(updated.name).toBe("Spring Sale v2");
    expect(updated.brand).toBe("New Brand");
    expect(updated.bookingUrl).toBe("https://example.test/new");

    await deleteCampaign({ id, businessId: DETAILING_BUSINESS_ID, actor: ACTOR });
    await expect(getCampaignOrThrow(id, DETAILING_BUSINESS_ID)).rejects.toBeTruthy();
  });

  it("refuses to edit or delete an approved campaign", async () => {
    const { campaign } = await seedCampaignWithImport([validRow()], "Locked Campaign");
    const id = campaign.id;
    await approveCampaign(id, APPROVER);
    await expect(updateCampaignDraft({
      id,
      businessId: DETAILING_BUSINESS_ID,
      actor: ACTOR,
      patch: { name: "Nope" },
    })).rejects.toMatchObject({ status: 409 });
    await expect(deleteCampaign({ id, businessId: DETAILING_BUSINESS_ID, actor: ACTOR }))
      .rejects.toMatchObject({ status: 409 });
  });
});

describe("business phone removal", () => {
  it("refuses to remove the last number and promotes another primary", async () => {
    const otherId = "b2222222-2222-4222-8222-222222222222";
    // Seeded businesses may already carry numbers: trim down to exactly one.
    let existing = await listBusinessPhones(otherId);
    while (existing.length > 1) {
      const removable = existing.find((row) => !row.isPrimary) ?? existing[1]!;
      await removeBusinessPhone({ businessId: otherId, phoneId: removable.id });
      existing = await listBusinessPhones(otherId);
    }
    const primary = existing[0] ?? await addBusinessPhone({ businessId: otherId, phoneE164: freshPhone(), makePrimary: true });
    await expect(removeBusinessPhone({ businessId: otherId, phoneId: primary.id }))
      .rejects.toMatchObject({ status: 409 });
    const second = await addBusinessPhone({ businessId: otherId, phoneE164: freshPhone(), makePrimary: false });
    // Make the seeded primary removable by removing it while a backup exists.
    const current = await listBusinessPhones(otherId);
    const primaryNow = current.find((row) => row.isPrimary) ?? primary;
    await removeBusinessPhone({ businessId: otherId, phoneId: primaryNow.id });
    const phones = await listBusinessPhones(otherId);
    expect(phones.some((row) => row.id === primaryNow.id)).toBe(false);
    expect(phones.find((row) => row.id === second.id)?.isPrimary).toBe(true);
  });
});

describe("scheduled claim integrity", () => {
  it("claim rechecks due time: rescheduled-to-future and cancelled rows are never claimed", async () => {
    const conversation = await freshConversation();
    const created = await createScheduledMessage({
      user: { id: ACTOR.id, email: ACTOR.email, name: "Alex" },
      businessId: DETAILING_BUSINESS_ID,
      businessSlug: DETAILING_SLUG,
      conversationId: conversation.id,
      body: "Due soon",
      scheduledFor: new Date(Date.now() + 31_000),
    });
    // Not due yet: claim must refuse.
    expect(await claimScheduledMessage(created.id)).toBeNull();
    // Simulate it becoming due, then being rescheduled into the future
    // between selection and claim.
    const db = await getDb();
    await db.update(scheduledMessages).set({ scheduledFor: new Date(Date.now() - 1000) }).where(eq(scheduledMessages.id, created.id));
    await updateScheduledMessage({
      businessId: DETAILING_BUSINESS_ID,
      id: created.id,
      body: "Due soon",
      scheduledFor: future(600),
      editorUserId: APPROVER.id,
    });
    expect(await claimScheduledMessage(created.id)).toBeNull();
    // Editing records the editor and preserves the creator.
    const [row] = await db.select().from(scheduledMessages).where(eq(scheduledMessages.id, created.id));
    expect(row?.updatedByUserId).toBe(APPROVER.id);
    expect(row?.createdByUserId).toBe(ACTOR.id);
    // Cancelled rows cannot be claimed either.
    await cancelScheduledMessage({ businessId: DETAILING_BUSINESS_ID, id: created.id, userId: ACTOR.id });
    expect(await claimScheduledMessage(created.id)).toBeNull();
  });

  it("a claimed (processing) message can no longer be edited", async () => {
    const conversation = await freshConversation();
    const created = await createScheduledMessage({
      user: { id: ACTOR.id, email: ACTOR.email, name: "Alex" },
      businessId: DETAILING_BUSINESS_ID,
      businessSlug: DETAILING_SLUG,
      conversationId: conversation.id,
      body: "Claim me",
      scheduledFor: new Date(Date.now() + 31_000),
    });
    const db = await getDb();
    await db.update(scheduledMessages).set({ scheduledFor: new Date(Date.now() - 1000) }).where(eq(scheduledMessages.id, created.id));
    expect(await claimScheduledMessage(created.id)).not.toBeNull();
    await expect(updateScheduledMessage({
      businessId: DETAILING_BUSINESS_ID,
      id: created.id,
      body: "Too late",
      scheduledFor: future(120),
    })).rejects.toMatchObject({ status: 409 });
  });

  it("stranded processing rows reconcile without duplicating or silently sending", async () => {
    const conversation = await freshConversation();
    const created = await createScheduledMessage({
      user: { id: ACTOR.id, email: ACTOR.email, name: "Alex" },
      businessId: DETAILING_BUSINESS_ID,
      businessSlug: DETAILING_SLUG,
      conversationId: conversation.id,
      body: "Stranded message",
      scheduledFor: new Date(Date.now() + 31_000),
    });
    const db = await getDb();
    await db.update(scheduledMessages).set({ scheduledFor: new Date(Date.now() - 1000) }).where(eq(scheduledMessages.id, created.id));
    const claimed = await claimScheduledMessage(created.id);
    expect(claimed).not.toBeNull();
    // Worker dies here: backdate the claim beyond the lease, then run recovery.
    await db.update(scheduledMessages).set({ claimedAt: new Date(Date.now() - 20 * 60_000) }).where(eq(scheduledMessages.id, created.id));
    const sendsBefore = mockSmsProvider.sends.length;
    const recovered = await recoverStrandedScheduledMessages();
    expect(recovered.recovered).toBeGreaterThanOrEqual(1);
    expect(mockSmsProvider.sends.length).toBe(sendsBefore);
    const [row] = await db.select().from(scheduledMessages).where(eq(scheduledMessages.id, created.id));
    expect(row?.status).toBe("failed");
    expect(row?.lastError).toMatch(/interrupt/i);
  });

  it.each(["unknown", "failed"])("does not report %s as sent after a worker interruption", async (status) => {
    const conversation = await freshConversation();
    const created = await createScheduledMessage({
      user: { id: ACTOR.id, email: ACTOR.email, name: "Alex" },
      businessId: DETAILING_BUSINESS_ID,
      businessSlug: DETAILING_SLUG,
      conversationId: conversation.id,
      body: "Landed but unrecorded",
      scheduledFor: new Date(Date.now() + 31_000),
    });

    const outcome = await sendOutboundSms({
      user: { id: ACTOR.id, email: ACTOR.email, name: "Alex" },
      businessId: DETAILING_BUSINESS_ID,
      businessSlug: DETAILING_SLUG,
      conversationId: conversation.id,
      body: "Landed but unrecorded",
      attachmentIds: [],
      clientRequestId: created.clientRequestId,
    });
    expect(outcome.ok).toBe(true);
    const sendsAfterLanding = mockSmsProvider.sends.length;
    const db = await getDb();
    await db.update(messages).set({ twilioSid: null, providerStatus: status }).where(eq(messages.clientRequestId, created.clientRequestId));
    await db.update(scheduledMessages).set({
      status: "processing",
      claimedAt: new Date(Date.now() - 20 * 60_000),
      attempts: 1,
    }).where(eq(scheduledMessages.id, created.id));
    const { processed } = await processDueScheduledMessages(5);
    expect(processed).toBe(0);
    expect(mockSmsProvider.sends.length).toBe(sendsAfterLanding);
    const [row] = await db.select().from(scheduledMessages).where(eq(scheduledMessages.id, created.id));
    expect(row?.status).toBe("failed");
  });

  it("stranded row whose send landed is marked sent with no second provider call", async () => {
    const conversation = await freshConversation();
    const created = await createScheduledMessage({
      user: { id: ACTOR.id, email: ACTOR.email, name: "Alex" },
      businessId: DETAILING_BUSINESS_ID,
      businessSlug: DETAILING_SLUG,
      conversationId: conversation.id,
      body: "Landed but unrecorded",
      scheduledFor: new Date(Date.now() + 31_000),
    });
    // The send actually lands (same client request id) before the worker dies.
    const outcome = await sendOutboundSms({
      user: { id: ACTOR.id, email: ACTOR.email, name: "Alex" },
      businessId: DETAILING_BUSINESS_ID,
      businessSlug: DETAILING_SLUG,
      conversationId: conversation.id,
      body: "Landed but unrecorded",
      attachmentIds: [],
      clientRequestId: created.clientRequestId,
    });
    expect(outcome.ok).toBe(true);
    const sendsAfterLanding = mockSmsProvider.sends.length;
    const db = await getDb();
    await db.update(scheduledMessages).set({
      status: "processing",
      claimedAt: new Date(Date.now() - 20 * 60_000),
      attempts: 1,
    }).where(eq(scheduledMessages.id, created.id));
    const { processed } = await processDueScheduledMessages(5);
    expect(processed).toBe(0);
    expect(mockSmsProvider.sends.length).toBe(sendsAfterLanding);
    const [row] = await db.select().from(scheduledMessages).where(eq(scheduledMessages.id, created.id));
    expect(row?.status).toBe("sent");
  });
});

describe("campaign concurrency integrity", () => {
  it("simultaneous submissions: exactly one wins", async () => {
    const created = await seedCampaign("Race Submit");
    await importRecipients({ campaignId: created.id, csvText: buildCsv([validRow()]), filename: "race.csv", actor: ACTOR });
    const results = await Promise.allSettled([
      submitForReview(created.id, ACTOR),
      submitForReview(created.id, ACTOR),
    ]);
    const fulfilled = results.filter((r) => r.status === "fulfilled");
    expect(fulfilled).toHaveLength(1);
    const after = await getCampaignOrThrow(created.id, DETAILING_BUSINESS_ID);
    expect(after.status).toBe("review");
  });

  it("draft edit racing submission leaves a consistent state (edited-in-draft or untouched-in-review)", async () => {
    for (let attempt = 0; attempt < 3; attempt++) {
      const created = await seedCampaign(`Race Edit ${attempt}`);
      await importRecipients({ campaignId: created.id, csvText: buildCsv([validRow()]), filename: `race-${attempt}.csv`, actor: ACTOR });
      const results = await Promise.allSettled([
        updateCampaignDraft({ id: created.id, businessId: DETAILING_BUSINESS_ID, actor: ACTOR, patch: { name: `Edited ${attempt}` } }),
        submitForReview(created.id, ACTOR),
      ]);
      const after = await getCampaignOrThrow(created.id, DETAILING_BUSINESS_ID);
      if (after.status === "review") {
        // Consistent outcomes only: edit rejected (name untouched), or edit
        // applied while still draft and then submitted (name changed).
        // The forbidden outcome is an edit landing after review began.
        if (results[0]?.status === "rejected") {
          expect(after.name).toBe(`Race Edit ${attempt}`);
        } else {
          expect(after.name).toBe(`Edited ${attempt}`);
        }
      } else {
        expect(after.status).toBe("draft");
        expect(after.name).toBe(`Edited ${attempt}`);
      }
    }
  });

  it("delete racing submission: campaign is either gone or in review, never both edited and deleted", async () => {
    const created = await seedCampaign("Race Delete");
    await importRecipients({ campaignId: created.id, csvText: buildCsv([validRow()]), filename: "race-del.csv", actor: ACTOR });
    const results = await Promise.allSettled([
      deleteCampaign({ id: created.id, businessId: DETAILING_BUSINESS_ID, actor: ACTOR }),
      submitForReview(created.id, ACTOR),
    ]);
    const fulfilled = results.filter((r) => r.status === "fulfilled");
    expect(fulfilled).toHaveLength(1);
    let status: string | null = null;
    try {
      status = (await getCampaignOrThrow(created.id, DETAILING_BUSINESS_ID)).status;
    } catch {
      status = null;
    }
    expect(status === null || status === "review").toBe(true);
  });

  it("simultaneous approvals: exactly one wins and the manifest stands", async () => {
    const { campaign } = await seedCampaignWithImport([validRow()], "Race Approve");
    const results = await Promise.allSettled([
      approveCampaign(campaign.id, APPROVER),
      approveCampaign(campaign.id, APPROVER),
    ]);
    const fulfilled = results.filter((r) => r.status === "fulfilled");
    expect(fulfilled).toHaveLength(1);
    const after = await getCampaignOrThrow(campaign.id, DETAILING_BUSINESS_ID);
    expect(after.status).toBe("approved");
    expect(after.manifestHash).toBeTruthy();
  });

  it("cancelled-after-send campaigns keep their history: delete is refused", async () => {
    const { campaign } = await seedCampaignWithImport([validRow()], "Partially Sent");
    await approveCampaign(campaign.id, APPROVER);
    const db = await getDb();
    // Simulate one recipient already transmitted before the cancel.
    await db.update(campaignRecipients).set({ sendStatus: "sent" }).where(eq(campaignRecipients.campaignId, campaign.id));
    await cancelCampaign(campaign.id, ACTOR);
    await expect(deleteCampaign({ id: campaign.id, businessId: DETAILING_BUSINESS_ID, actor: ACTOR }))
      .rejects.toMatchObject({ status: 409 });
    const after = await getCampaignOrThrow(campaign.id, DETAILING_BUSINESS_ID);
    expect(after.status).toBe("cancelled");
    const rows = await db.select().from(campaignRecipients).where(eq(campaignRecipients.campaignId, campaign.id));
    expect(rows.length).toBeGreaterThan(0);
  });

  it("deleting a draft with imported recipients removes the whole draft", async () => {
    const created = await seedCampaign("Disposable Draft");
    await importRecipients({ campaignId: created.id, csvText: buildCsv([validRow(), validRow()]), filename: "disp.csv", actor: ACTOR });
    await deleteCampaign({ id: created.id, businessId: DETAILING_BUSINESS_ID, actor: ACTOR });
    const db = await getDb();
    const rows = await db.select().from(campaignRecipients).where(eq(campaignRecipients.campaignId, created.id));
    expect(rows).toHaveLength(0);
  });

  it("brand edit in draft clears frozen renders so approval re-freezes current copy", async () => {
    const { campaign } = await seedCampaignWithImport([validRow()], "Brand Edit");
    await approveCampaign(campaign.id, APPROVER);
    const db = await getDb();
    const [frozen] = await db.select().from(campaignRecipients).where(eq(campaignRecipients.campaignId, campaign.id));
    expect(frozen?.renderedBody).toBeTruthy();
    await invalidateApproval(campaign.id, ACTOR, "test invalidate");
    await sendBackToDraft(campaign.id, ACTOR);
    await updateCampaignDraft({ id: campaign.id, businessId: DETAILING_BUSINESS_ID, actor: ACTOR, patch: { brand: "Renamed Brand" } });
    const [after] = await db.select().from(campaignRecipients).where(eq(campaignRecipients.campaignId, campaign.id));
    expect(after?.renderedBody).toBeNull();
  });
});

describe("phone number atomicity", () => {
  const BIZ = "b2222222-2222-4222-8222-222222222222";

  async function trimToOne(): Promise<{ id: string; phoneE164: string }> {
    let rows = await listBusinessPhones(BIZ);
    while (rows.length > 1) {
      const removable = rows.find((r) => !r.isPrimary) ?? rows[1]!;
      await removeBusinessPhone({ businessId: BIZ, phoneId: removable.id });
      rows = await listBusinessPhones(BIZ);
    }
    if (rows[0]) return rows[0];
    const made = await addBusinessPhone({ businessId: BIZ, phoneE164: freshPhone(), makePrimary: true });
    return made;
  }

  it("a duplicate add with makePrimary never clears the existing primary", async () => {
    const primary = await trimToOne();
    await expect(addBusinessPhone({ businessId: BIZ, phoneE164: primary.phoneE164, makePrimary: true }))
      .rejects.toMatchObject({ status: 409 });
    const rows = await listBusinessPhones(BIZ);
    const primaries = rows.filter((r) => r.isPrimary);
    expect(primaries).toHaveLength(1);
    expect(primaries[0]?.id).toBe(primary.id);
  });

  it("an invalid add with makePrimary never clears the existing primary", async () => {
    const primary = await trimToOne();
    await expect(addBusinessPhone({ businessId: BIZ, phoneE164: "not-a-number", makePrimary: true }))
      .rejects.toMatchObject({ status: 400 });
    const rows = await listBusinessPhones(BIZ);
    expect(rows.filter((r) => r.isPrimary)).toHaveLength(1);
    expect(rows.find((r) => r.isPrimary)?.id).toBe(primary.id);
  });

  it("concurrent removals of the last two numbers leave exactly one", async () => {
    const only = await trimToOne();
    const second = await addBusinessPhone({ businessId: BIZ, phoneE164: freshPhone(), makePrimary: false });
    const results = await Promise.allSettled([
      removeBusinessPhone({ businessId: BIZ, phoneId: only.id }),
      removeBusinessPhone({ businessId: BIZ, phoneId: second.id }),
    ]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect(results.filter((r) => r.status === "rejected")).toHaveLength(1);
    const rows = await listBusinessPhones(BIZ);
    expect(rows).toHaveLength(1);
    expect(rows[0]?.isPrimary).toBe(true);
  });

  it("concurrent makePrimary adds leave exactly one primary", async () => {
    await trimToOne();
    const randPhone = () => `+1902777${String(Math.floor(Math.random() * 90000) + 10000)}`;
    await Promise.allSettled([
      addBusinessPhone({ businessId: BIZ, phoneE164: randPhone(), makePrimary: true }),
      addBusinessPhone({ businessId: BIZ, phoneE164: randPhone(), makePrimary: true }),
      addBusinessPhone({ businessId: BIZ, phoneE164: randPhone(), makePrimary: true }),
    ]);
    const rows = await listBusinessPhones(BIZ);
    expect(rows.filter((r) => r.isPrimary)).toHaveLength(1);
  });

  it("scheduled messages still send exactly once from the surviving primary after the old primary is removed", async () => {
    const primary = await trimToOne();
    const backup = await addBusinessPhone({ businessId: BIZ, phoneE164: freshPhone(), makePrimary: false, smsEnabled: true });
    const conversation = await createConversationForOutbound(BIZ, freshPhone());
    const created = await createScheduledMessage({
      user: { id: ACTOR.id, email: ACTOR.email, name: "Alex" },
      businessId: BIZ,
      businessSlug: "other-business",
      conversationId: conversation.id,
      body: "After phone change",
      scheduledFor: new Date(Date.now() + 31_000),
    });
    const db = await getDb();
    await db.update(scheduledMessages).set({ scheduledFor: new Date(Date.now() - 1000) }).where(eq(scheduledMessages.id, created.id));
    await removeBusinessPhone({ businessId: BIZ, phoneId: primary.id });
    const sendsBefore = mockSmsProvider.sends.length;
    const result = await processDueScheduledMessages(10);
    expect(result.sent).toBe(1);
    expect(mockSmsProvider.sends.length).toBe(sendsBefore + 1);
    expect(mockSmsProvider.sends[sendsBefore]?.from).toBe(backup.phoneE164);
    const [row] = await db.select().from(scheduledMessages).where(eq(scheduledMessages.id, created.id));
    expect(row?.status).toBe("sent");
  });
});
