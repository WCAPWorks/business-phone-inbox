import { DETAILING_BUSINESS_ID } from "@/lib/business/ids";
import { beforeEach, describe, expect, it } from "vitest";
import { and, eq } from "drizzle-orm";
import { campaignRecipients, campaigns, messages } from "@/db/schema";
import { getDb } from "@/lib/db";
import { resetEnvCache } from "@/lib/env";
import { applyCampaignStatusCallback } from "@/lib/campaigns/status";
import {
  approveCampaign,
  confirmCompliance,
  getCampaignOrThrow,
  recipientCounts,
  testSendCampaign,
} from "@/lib/campaigns/service";
import {
  cancelCampaign,
  pauseCampaign,
  pendingSendCount,
  processBatch,
  reconcileRecipient,
  resolveRecipient,
  startSending,
} from "@/lib/campaigns/sender";
import { isSuppressed, suppressPhone } from "@/lib/campaigns/suppression";
import { mockSmsProvider } from "@/lib/twilio/mock-provider";
import { setSmsProviderForTests } from "@/lib/twilio/provider";
import { ACTOR, APPROVER, buildCsv, freshPhone, seedCampaignWithImport, validRow } from "./campaign-helpers";

async function readyCampaign(rows: string[], name: string) {
  const { campaign } = await seedCampaignWithImport(rows, name);
  await approveCampaign(campaign.id, APPROVER);
  await confirmCompliance(campaign.id, ACTOR, true);
  await testSendCampaign({ campaignId: campaign.id, to: freshPhone(), actor: ACTOR });
  return campaign;
}

async function rowsOf(campaignId: string) {
  const db = await getDb();
  return db.select().from(campaignRecipients).where(eq(campaignRecipients.campaignId, campaignId));
}

describe("campaign send engine", () => {
  beforeEach(() => {
    mockSmsProvider.reset();
    setSmsProviderForTests(mockSmsProvider);
    process.env.ALLOW_LIVE_SMS_CAMPAIGNS = "true";
    process.env.TWILIO_LIVE_SEND_ENABLED = "false";
    process.env.ALLOW_MOCK_SEND = "true";
    delete process.env.TWILIO_MESSAGING_SERVICE_SID;
    resetEnvCache();
  });

  it("sends the frozen bodies exactly once and completes", async () => {
    const campaign = await readyCampaign(
      [validRow({ first_name: "Sarah", source_customer_id: "HP-1" }), validRow({ first_name: "Mike", source_customer_id: "HP-2" })],
      "Happy path",
    );
    mockSmsProvider.reset();
    const result = await startSending({ campaignId: campaign.id, confirmation: "SEND 2", actor: ACTOR });
    expect(result.done).toBe(true);
    expect(result.sent).toBe(2);
    expect(mockSmsProvider.sends).toHaveLength(2);
    const rows = await rowsOf(campaign.id);
    for (const row of rows) {
      const sent = mockSmsProvider.sends.find((s) => s.to === row.phoneE164);
      expect(sent?.body).toBe(row.renderedBody);
      expect(row.sendStatus).toBe("sent");
      expect(row.twilioSid).toBeTruthy();
    }
    expect(rows.find((r) => r.renderedFirstName === "Sarah")?.renderedBody).toContain("Hey Sarah,");
    // Mirrored into inbox history so replies thread.
    const db = await getDb();
    const mirrored = await db.select().from(messages).where(eq(messages.twilioSid, rows[0].twilioSid!));
    expect(mirrored).toHaveLength(1);
    expect((await getCampaignOrThrow(campaign.id)).status).toBe("completed");
    const again = await processBatch({ campaignId: campaign.id, actor: ACTOR });
    expect(again.done).toBe(true);
    expect(mockSmsProvider.sends).toHaveLength(2);
  });

  it("blocks live sends unless every gate passes", async () => {
    const { campaign } = await seedCampaignWithImport([validRow({ source_customer_id: "G-1" })], "Gates");
    await approveCampaign(campaign.id, APPROVER);
    await expect(startSending({ campaignId: campaign.id, confirmation: "SEND 1", actor: ACTOR })).rejects.toMatchObject({
      code: "COMPLIANCE",
    });
    await confirmCompliance(campaign.id, ACTOR, true);
    await expect(startSending({ campaignId: campaign.id, confirmation: "SEND 1", actor: ACTOR })).rejects.toMatchObject({
      code: "TEST_SEND",
    });
    await testSendCampaign({ campaignId: campaign.id, to: freshPhone(), actor: ACTOR });
    await expect(startSending({ campaignId: campaign.id, confirmation: "SEND 2", actor: ACTOR })).rejects.toMatchObject({
      code: "BAD_CONFIRMATION",
    });
    process.env.ALLOW_LIVE_SMS_CAMPAIGNS = "false";
    resetEnvCache();
    await expect(startSending({ campaignId: campaign.id, confirmation: "SEND 1", actor: ACTOR })).rejects.toMatchObject({
      code: "CAMPAIGN_FLAG",
    });
    expect(mockSmsProvider.sends).toHaveLength(1); // only the test send
  });

  it("survives double starts and concurrent batches without duplicates", async () => {
    const campaign = await readyCampaign(
      [validRow({ source_customer_id: "CC-1" }), validRow({ source_customer_id: "CC-2" }), validRow({ source_customer_id: "CC-3" })],
      "Concurrency",
    );
    mockSmsProvider.reset();
    const first = await startSending({ campaignId: campaign.id, confirmation: "SEND 3", actor: ACTOR, batchSize: 1 });
    expect(first.sent).toBe(1);
    await expect(startSending({ campaignId: campaign.id, confirmation: "SEND 2", actor: ACTOR })).rejects.toMatchObject({
      code: "BAD_TRANSITION",
    });
    const [a, b] = await Promise.all([
      processBatch({ campaignId: campaign.id, actor: ACTOR, batchSize: 10 }),
      processBatch({ campaignId: campaign.id, actor: ACTOR, batchSize: 10 }),
    ]);
    expect(a.sent + b.sent).toBe(2);
    expect(mockSmsProvider.sends).toHaveLength(3);
    const tos = mockSmsProvider.sends.map((s) => s.to);
    expect(new Set(tos).size).toBe(3);
    expect((await getCampaignOrThrow(campaign.id)).status).toBe("completed");
  });

  it("never auto-retries ambiguous outcomes", async () => {
    const campaign = await readyCampaign(
      [validRow({ source_customer_id: "AM-1" }), validRow({ source_customer_id: "AM-2" })],
      "Ambiguous",
    );
    mockSmsProvider.reset();
    mockSmsProvider.nextResult = { kind: "ambiguous", errorMessage: "socket timeout" };
    const result = await startSending({ campaignId: campaign.id, confirmation: "SEND 2", actor: ACTOR });
    expect(result.needsReconciliation).toBe(1);
    expect(result.sent).toBe(1);
    expect(result.done).toBe(false);
    expect(result.reason).toBe("reconciliation_required");
    const rows = await rowsOf(campaign.id);
    expect(rows.filter((r) => r.sendStatus === "needs_reconciliation")).toHaveLength(1);
    const again = await processBatch({ campaignId: campaign.id, actor: ACTOR });
    expect(again.sent).toBe(0);
    expect(mockSmsProvider.sends).toHaveLength(1);
    const stuck = rows.find((r) => r.sendStatus === "needs_reconciliation")!;
    const unresolved = await reconcileRecipient({ campaignId: campaign.id, recipientId: stuck.id, actor: ACTOR });
    expect(unresolved.resolved).toBe(false);
    await resolveRecipient({ campaignId: campaign.id, recipientId: stuck.id, actor: ACTOR });
    const final = await processBatch({ campaignId: campaign.id, actor: ACTOR });
    expect(final.done).toBe(true);
    expect(mockSmsProvider.sends).toHaveLength(1);
  });

  it("marks 21610 rejections failed and suppresses the number", async () => {
    const phone = freshPhone();
    const campaign = await readyCampaign([validRow({ phone_e164: phone, source_customer_id: "OO-1" })], "Optout error");
    mockSmsProvider.reset();
    mockSmsProvider.nextResult = { kind: "rejected", errorCode: "21610", errorMessage: "unsubscribed" };
    const result = await startSending({ campaignId: campaign.id, confirmation: "SEND 1", actor: ACTOR });
    expect(result.failed).toBe(1);
    expect(await isSuppressed(DETAILING_BUSINESS_ID, phone)).toBe(true);
    const [row] = await rowsOf(campaign.id);
    expect(row).toMatchObject({ sendStatus: "failed", twilioErrorCode: "21610" });
  });

  it("skips post-approval STOPs without invalidating the campaign", async () => {
    const phone = freshPhone();
    const campaign = await readyCampaign(
      [validRow({ phone_e164: phone, source_customer_id: "DR-1" }), validRow({ source_customer_id: "DR-2" })],
      "PostApprovalStop",
    );
    await suppressPhone({ businessId: DETAILING_BUSINESS_ID, phone, source: "test", reason: "STOP after approval" });
    mockSmsProvider.reset();
    const result = await startSending({ campaignId: campaign.id, confirmation: "SEND 1", actor: ACTOR });
    expect(result.done).toBe(true);
    expect(result.sent).toBe(1);
    expect(result.skipped).toBe(1);
    expect(mockSmsProvider.sends.every((s) => s.to !== phone)).toBe(true);
  });

  it("invalidates approval when the frozen set drifts", async () => {
    const campaign = await readyCampaign(
      [validRow({ source_customer_id: "DF-1" }), validRow({ source_customer_id: "DF-2" })],
      "Drift",
    );
    const db = await getDb();
    const rows = await rowsOf(campaign.id);
    await db.update(campaignRecipients).set({ eligibility: "excluded" }).where(eq(campaignRecipients.id, rows[0].id));
    await expect(startSending({ campaignId: campaign.id, confirmation: "SEND 1", actor: ACTOR })).rejects.toMatchObject({
      code: "MANIFEST_DRIFT",
    });
    expect((await getCampaignOrThrow(campaign.id)).status).toBe("review");
  });

  it("skips mid-flight STOPs and supports pause, resume, and cancel", async () => {
    const campaign = await readyCampaign(
      [
        validRow({ source_customer_id: "MF-1" }),
        validRow({ source_customer_id: "MF-2" }),
        validRow({ source_customer_id: "MF-3" }),
      ],
      "Midflight",
    );
    mockSmsProvider.reset();
    const first = await startSending({ campaignId: campaign.id, confirmation: "SEND 3", actor: ACTOR, batchSize: 1 });
    expect(first.sent).toBe(1);
    const sentTo = mockSmsProvider.sends[0].to;
    const pending = (await rowsOf(campaign.id)).find((r) => r.phoneE164 !== sentTo && r.sendStatus === "pending")!;
    await suppressPhone({ businessId: DETAILING_BUSINESS_ID, phone: pending.phoneE164, source: "test", reason: "STOP mid-flight" });
    await pauseCampaign(campaign.id, ACTOR);
    const paused = await processBatch({ campaignId: campaign.id, actor: ACTOR });
    expect(paused.sent).toBe(0);
    expect(paused.status).toBe("paused");
    const { resumeCampaign } = await import("@/lib/campaigns/sender");
    const resumed = await resumeCampaign({ campaignId: campaign.id, actor: ACTOR });
    expect(resumed.done).toBe(true);
    expect(mockSmsProvider.sends).toHaveLength(2);
    expect(mockSmsProvider.sends.every((s) => s.to !== pending.phoneE164)).toBe(true);
    const counts = await recipientCounts(campaign.id);
    expect(counts).toMatchObject({ sent: 2, skippedSuppressed: 1 });

    const cancelTarget = await readyCampaign([validRow({ source_customer_id: "CX-1" }), validRow({ source_customer_id: "CX-2" })], "Cancel");
    mockSmsProvider.reset();
    await startSending({ campaignId: cancelTarget.id, confirmation: "SEND 2", actor: ACTOR, batchSize: 1 });
    await cancelCampaign(cancelTarget.id, ACTOR);
    const after = await processBatch({ campaignId: cancelTarget.id, actor: ACTOR });
    expect(after.sent).toBe(0);
    expect((await getCampaignOrThrow(cancelTarget.id)).status).toBe("cancelled");
    expect(await pendingSendCount(cancelTarget.id)).toBe(0);
  });

  it("converts stale claims to reconciliation-required, never pending", async () => {
    const campaign = await readyCampaign([validRow({ source_customer_id: "ST-1" })], "Stale");
    mockSmsProvider.reset();
    const db = await getDb();
    await db.update(campaigns).set({ status: "sending" }).where(eq(campaigns.id, campaign.id));
    await db
      .update(campaignRecipients)
      .set({ sendStatus: "sending", claimedAt: new Date(Date.now() - 60 * 60_000) })
      .where(eq(campaignRecipients.campaignId, campaign.id));
    const result = await processBatch({ campaignId: campaign.id, actor: ACTOR });
    expect(result.reason).toBe("reconciliation_required");
    expect(mockSmsProvider.sends).toHaveLength(0);
    const [row] = await rowsOf(campaign.id);
    expect(row.sendStatus).toBe("needs_reconciliation");
  });

  it("refuses to send when the frozen body was altered", async () => {
    const campaign = await readyCampaign([validRow({ source_customer_id: "TP-1" })], "Tamper");
    const db = await getDb();
    await db
      .update(campaignRecipients)
      .set({ renderedBody: "Hacked message" })
      .where(eq(campaignRecipients.campaignId, campaign.id));
    await expect(startSending({ campaignId: campaign.id, confirmation: "SEND 1", actor: ACTOR })).rejects.toMatchObject({
      code: "BODY_MISMATCH",
    });
    expect(mockSmsProvider.sends).toHaveLength(1);
  });

  it("uses the messaging service when configured", async () => {
    process.env.TWILIO_MESSAGING_SERVICE_SID = "MGaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
    resetEnvCache();
    const campaign = await readyCampaign([validRow({ source_customer_id: "MS-1" })], "Service");
    mockSmsProvider.reset();
    await startSending({ campaignId: campaign.id, confirmation: "SEND 1", actor: ACTOR });
    expect(mockSmsProvider.sends[0].messagingServiceSid).toBe("MGaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa");
  });

  it("applies delivery callbacks forward-only", async () => {
    const campaign = await readyCampaign(
      [validRow({ source_customer_id: "CB-1" }), validRow({ source_customer_id: "CB-2" }), validRow({ source_customer_id: "CB-3" })],
      "Callbacks",
    );
    mockSmsProvider.reset();
    await startSending({ campaignId: campaign.id, confirmation: "SEND 3", actor: ACTOR });
    const rows = await rowsOf(campaign.id);
    const [a, b, c] = rows;
    expect((await applyCampaignStatusCallback({ MessageSid: a.twilioSid!, MessageStatus: "delivered" })).updated).toBe(true);
    expect((await applyCampaignStatusCallback({ MessageSid: a.twilioSid!, MessageStatus: "sent" })).updated).toBe(false);
    await applyCampaignStatusCallback({ MessageSid: b.twilioSid!, MessageStatus: "undelivered", ErrorCode: "30003" });
    await applyCampaignStatusCallback({ MessageSid: c.twilioSid!, MessageStatus: "failed", ErrorCode: "30007" });
    expect((await applyCampaignStatusCallback({ MessageSid: "SM_unknown", MessageStatus: "delivered" })).updated).toBe(false);
    const db = await getDb();
    const [ra] = await db.select().from(campaignRecipients).where(eq(campaignRecipients.id, a.id));
    const [rb] = await db.select().from(campaignRecipients).where(eq(campaignRecipients.id, b.id));
    expect(ra.sendStatus).toBe("delivered");
    expect(ra.deliveredAt).toBeTruthy();
    expect(rb.sendStatus).toBe("undelivered");
    // Late duplicate is a no-op.
    expect((await applyCampaignStatusCallback({ MessageSid: a.twilioSid!, MessageStatus: "delivered" })).updated).toBe(false);
  });

  it("reconciles against Twilio evidence only", async () => {
    const campaign = await readyCampaign(
      [validRow({ source_customer_id: "RC-1" }), validRow({ source_customer_id: "RC-2" })],
      "Reconcile",
    );
    mockSmsProvider.reset();
    mockSmsProvider.nextResult = { kind: "ambiguous", errorMessage: "timeout" };
    await startSending({ campaignId: campaign.id, confirmation: "SEND 2", actor: ACTOR, batchSize: 1 });
    const db = await getDb();
    const [stuck] = await db
      .select()
      .from(campaignRecipients)
      .where(and(eq(campaignRecipients.campaignId, campaign.id), eq(campaignRecipients.sendStatus, "needs_reconciliation")));
    // Zero matches: unresolved.
    expect((await reconcileRecipient({ campaignId: campaign.id, recipientId: stuck.id, actor: ACTOR })).resolved).toBe(false);
    // Exactly one body-hash match: resolved and attached.
    mockSmsProvider.listed = [
      {
        sid: "SM_matched000000000000000000000001",
        to: stuck.phoneE164,
        from: "+19025550101",
        body: stuck.renderedBody,
        status: "delivered",
        dateCreated: new Date(),
        dateSent: new Date(),
        errorCode: null,
        numSegments: "3",
      },
    ];
    const resolved = await reconcileRecipient({ campaignId: campaign.id, recipientId: stuck.id, actor: ACTOR });
    expect(resolved.resolved).toBe(true);
    const [after] = await db.select().from(campaignRecipients).where(eq(campaignRecipients.id, stuck.id));
    expect(after).toMatchObject({ sendStatus: "delivered", twilioSid: "SM_matched000000000000000000000001" });
  });

  it("keeps the import CSV available for audit but never re-sends completed work", async () => {
    const campaign = await readyCampaign([validRow({ source_customer_id: "AU-1" })], "Audit");
    mockSmsProvider.reset();
    await startSending({ campaignId: campaign.id, confirmation: "SEND 1", actor: ACTOR });
    await expect(
      (await import("@/lib/campaigns/service")).importRecipients({
        campaignId: campaign.id,
        csvText: buildCsv([validRow({ source_customer_id: "AU-2" })]),
        filename: "late.csv",
        actor: ACTOR,
      }),
    ).rejects.toMatchObject({ code: "IMPORT_LOCKED" });
  });
});
