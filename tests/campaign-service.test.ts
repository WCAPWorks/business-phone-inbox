import { DETAILING_BUSINESS_ID } from "@/lib/business/ids";
import { beforeEach, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { campaignRecipients, campaigns } from "@/db/schema";
import { getDb } from "@/lib/db";
import { resetEnvCache } from "@/lib/env";
import { computeManifestHash } from "@/lib/campaigns/service";
import {
  approveCampaign,
  confirmCompliance,
  createCampaign,
  invalidateApproval,
  recipientCounts,
  submitForReview,
  testSendCampaign,
} from "@/lib/campaigns/service";
import { suppressPhone } from "@/lib/campaigns/suppression";
import { mockSmsProvider } from "@/lib/twilio/mock-provider";
import { setSmsProviderForTests } from "@/lib/twilio/provider";
import { ACTOR, APPROVER, freshPhone, seedCampaign, seedCampaignWithImport, validRow } from "./campaign-helpers";

describe("campaign lifecycle", () => {
  beforeEach(() => {
    mockSmsProvider.reset();
    setSmsProviderForTests(mockSmsProvider);
    resetEnvCache();
  });

  it("creates campaigns with safe defaults and rejects bad input", async () => {
    const campaign = await seedCampaign("Lifecycle");
    expect(campaign.status).toBe("draft");
    expect(campaign.bookingUrl).toBe("");
    await expect(createCampaign({ businessId: DETAILING_BUSINESS_ID, name: "x", bookingUrl: "ftp://evil.example", actor: ACTOR })).rejects.toMatchObject({
      code: "BAD_BOOKING_URL",
    });
    await expect(createCampaign({ businessId: DETAILING_BUSINESS_ID, name: "x", offerExpiryDate: "2020-01-01", actor: ACTOR })).rejects.toMatchObject({
      code: "ALREADY_EXPIRED",
    });
    await expect(createCampaign({ businessId: DETAILING_BUSINESS_ID, name: "   ", actor: ACTOR })).rejects.toMatchObject({ code: "BAD_NAME" });
  });

  it("enforces the state machine server-side", async () => {
    const campaign = await seedCampaign("States");
    await expect(submitForReview(campaign.id, ACTOR)).rejects.toMatchObject({ code: "NO_IMPORT" });
    await expect(approveCampaign(campaign.id, APPROVER)).rejects.toMatchObject({ code: "BAD_TRANSITION" });
    await expect(confirmCompliance(campaign.id, ACTOR, true)).rejects.toMatchObject({ code: "BAD_TRANSITION" });
    await expect(confirmCompliance(campaign.id, ACTOR, false)).rejects.toMatchObject({ code: "NOT_CONFIRMED" });
  });

  it("approves only with frozen bodies, hashes, and a manifest", async () => {
    const phone = freshPhone();
    const { campaign } = await seedCampaignWithImport([
      validRow({ phone_e164: phone, first_name: "Sarah", source_customer_id: "FZ-1" }),
      validRow({ first_name: "NULL", source_customer_id: "FZ-2" }),
    ]);
    const approved = await approveCampaign(campaign.id, APPROVER);
    expect(approved.status).toBe("approved");
    expect(approved.manifestHash).toBeTruthy();
    const db = await getDb();
    const rows = await db.select().from(campaignRecipients).where(eq(campaignRecipients.campaignId, campaign.id));
    expect(rows).toHaveLength(2);
    for (const row of rows) {
      expect(row.renderedBody).toBeTruthy();
      expect(row.renderedBodyHash).toBeTruthy();
      expect(row.renderedBody).not.toContain("{first_name}");
    }
    const sarah = rows.find((r) => r.phoneE164 === phone)!;
    expect(sarah.renderedFirstName).toBe("Sarah");
    expect(sarah.renderedBody).toContain("Hey Sarah,");
    const fallback = rows.find((r) => r.phoneE164 !== phone)!;
    expect(fallback.renderedFirstName).toBeNull();
    expect(fallback.renderedBody).toContain("Hey, it's Demo Detailing");
    expect(await computeManifestHash(campaign.id)).toBe(approved.manifestHash);
    const counts = await recipientCounts(campaign.id);
    expect(counts).toMatchObject({ total: 2, ready: 2, pending: 2 });
  });

  it("auto-excludes post-import suppressions at approval and invalidates on demand", async () => {
    const phone = freshPhone();
    const { campaign } = await seedCampaignWithImport([validRow({ phone_e164: phone, source_customer_id: "SUP-1" })]);
    await suppressPhone({ businessId: DETAILING_BUSINESS_ID, phone, source: "test", reason: "late STOP" });
    await expect(approveCampaign(campaign.id, APPROVER)).rejects.toMatchObject({ code: "NO_READY" });
    const db = await getDb();
    const [row] = await db.select().from(campaignRecipients).where(eq(campaignRecipients.campaignId, campaign.id)).limit(1);
    expect(row).toMatchObject({ eligibility: "excluded", reviewReason: "suppressed" });
  });

  it("invalidates approval back to review and clears the manifest", async () => {
    const { campaign } = await seedCampaignWithImport([validRow({ source_customer_id: "INV-1" })]);
    await approveCampaign(campaign.id, APPROVER);
    await confirmCompliance(campaign.id, ACTOR, true);
    const back = await invalidateApproval(campaign.id, ACTOR, "test");
    expect(back.status).toBe("review");
    expect(back.manifestHash).toBeNull();
    expect(back.complianceConfirmedAt).toBeNull();
  });

  it("test-sends the exact template without touching recipients", async () => {
    const { campaign } = await seedCampaignWithImport([validRow({ source_customer_id: "TS-1" })]);
    await expect(
      testSendCampaign({ campaignId: campaign.id, to: freshPhone(), actor: ACTOR }),
    ).rejects.toMatchObject({ code: "BAD_TRANSITION" });
    await approveCampaign(campaign.id, APPROVER);
    const result = await testSendCampaign({ campaignId: campaign.id, to: freshPhone(), firstName: "Ava", actor: ACTOR });
    expect(result.ok).toBe(true);
    expect(mockSmsProvider.sends).toHaveLength(1);
    expect(mockSmsProvider.sends[0].body).toContain("Hey Ava,");
    const db = await getDb();
    const [updated] = await db.select().from(campaigns).where(eq(campaigns.id, campaign.id)).limit(1);
    expect(updated.testSendStatus).toBe("sent");
    const rows = await db.select().from(campaignRecipients).where(eq(campaignRecipients.campaignId, campaign.id));
    expect(rows.every((r) => r.sendStatus === "pending")).toBe(true);
    // An expired campaign blocks even test sends.
    await db.update(campaigns).set({ offerExpiresAt: new Date("2020-01-01") }).where(eq(campaigns.id, campaign.id));
    await expect(testSendCampaign({ campaignId: campaign.id, to: freshPhone(), actor: ACTOR })).rejects.toMatchObject({
      code: "EXPIRED",
    });
  });
});
