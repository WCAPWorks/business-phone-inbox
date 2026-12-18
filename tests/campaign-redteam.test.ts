import { DETAILING_BUSINESS_ID } from "@/lib/business/ids";
import { beforeEach, describe, expect, it } from "vitest";
import twilio from "twilio";
import { eq } from "drizzle-orm";
import { campaignRecipients, campaigns } from "@/db/schema";
import { getDb } from "@/lib/db";
import { resetEnvCache } from "@/lib/env";
import { POST as campaignStatusPost } from "@/app/api/twilio/campaign-status/route";
import { POST as inboundPost } from "@/app/api/twilio/inbound/route";
import { resetWebhookRateLimitsForTests } from "@/lib/security/rate-limit";
import { webhookUrl } from "@/lib/twilio/validate";
import { mockSmsProvider } from "@/lib/twilio/mock-provider";
import { setSmsProviderForTests } from "@/lib/twilio/provider";
import {
  approveCampaign,
  confirmCompliance,
  importRecipients,
  submitForReview,
  testSendCampaign,
} from "@/lib/campaigns/service";
import { resolveRecipient, startSending } from "@/lib/campaigns/sender";
import { isSuppressed, suppressPhone } from "@/lib/campaigns/suppression";
import { ACTOR, APPROVER, buildCsv, freshPhone, seedCampaignWithImport, validRow } from "./campaign-helpers";

function signedCampaignStatus(params: Record<string, string>, token = process.env.TWILIO_AUTH_TOKEN!) {
  const url = webhookUrl("/api/twilio/campaign-status");
  return new Request(url, {
    method: "POST",
    headers: {
      "Content-Type": "application/x-www-form-urlencoded",
      "X-Twilio-Signature": twilio.getExpectedTwilioSignature(token, url, params),
    },
    body: new URLSearchParams(params),
  });
}

function signedInbound(params: Record<string, string>, token = process.env.TWILIO_AUTH_TOKEN!) {
  const url = webhookUrl("/api/twilio/inbound");
  return new Request(url, {
    method: "POST",
    headers: {
      "Content-Type": "application/x-www-form-urlencoded",
      "X-Twilio-Signature": twilio.getExpectedTwilioSignature(token, url, params),
    },
    body: new URLSearchParams(params),
  });
}

async function readyCampaign(rows: string[], name: string) {
  const { campaign } = await seedCampaignWithImport(rows, name);
  await approveCampaign(campaign.id, APPROVER);
  await confirmCompliance(campaign.id, ACTOR, true);
  await testSendCampaign({ campaignId: campaign.id, to: freshPhone(), actor: ACTOR });
  return campaign;
}

describe("campaign red team", () => {
  beforeEach(() => {
    mockSmsProvider.reset();
    setSmsProviderForTests(mockSmsProvider);
    resetWebhookRateLimitsForTests();
    process.env.ALLOW_LIVE_SMS_CAMPAIGNS = "true";
    process.env.TWILIO_LIVE_SEND_ENABLED = "false";
    process.env.ALLOW_MOCK_SEND = "true";
    resetEnvCache();
  });

  it("accepts signed campaign callbacks, rejects forged ones", async () => {
    const campaign = await readyCampaign([validRow({ source_customer_id: "RT-1" })], "RedteamCB");
    mockSmsProvider.reset();
    await startSending({ campaignId: campaign.id, confirmation: "SEND 1", actor: ACTOR });
    const db = await getDb();
    const [row] = await db.select().from(campaignRecipients).where(eq(campaignRecipients.campaignId, campaign.id));
    const forged = await campaignStatusPost(
      signedCampaignStatus({ MessageSid: row.twilioSid!, MessageStatus: "delivered" }, "wrong-token"),
    );
    expect(forged.status).toBe(403);
    const valid = await campaignStatusPost(
      signedCampaignStatus({
        MessageSid: row.twilioSid!,
        MessageStatus: "delivered",
        FutureTwilioField: "tolerated",
        NumSegments: "3",
      }),
    );
    expect(valid.status).toBe(200);
    const [after] = await db.select().from(campaignRecipients).where(eq(campaignRecipients.id, row.id));
    expect(after.sendStatus).toBe("delivered");
    // Stale + duplicate callbacks cannot regress or duplicate.
    const stale = await campaignStatusPost(signedCampaignStatus({ MessageSid: row.twilioSid!, MessageStatus: "sent" }));
    expect(stale.status).toBe(200);
    const [still] = await db.select().from(campaignRecipients).where(eq(campaignRecipients.id, row.id));
    expect(still.sendStatus).toBe("delivered");
    // Malformed payload is a no-op, not a crash.
    const malformed = await campaignStatusPost(signedCampaignStatus({ Hello: "world" }));
    expect(malformed.status).toBe(200);
  });

  it("throttles campaign callback floods before DB work", async () => {
    const sid = "SM_flood000000000000000000000001";
    let throttled = 0;
    for (let i = 0; i < 130; i += 1) {
      const response = await campaignStatusPost(signedCampaignStatus({ MessageSid: sid, MessageStatus: "sent" }));
      if (response.status === 429) throttled += 1;
    }
    expect(throttled).toBeGreaterThan(0);
  });

  it("cannot forge STOP/START suppression changes", async () => {
    const victim = freshPhone();
    const forgedStop = await inboundPost(
      signedInbound({ From: victim, Body: "STOP", MessageSid: "SM_forge1", To: "+19025550101" }, "wrong-token"),
    );
    expect(forgedStop.status).toBe(403);
    expect(await isSuppressed(DETAILING_BUSINESS_ID, victim)).toBe(false);
    await suppressPhone({ businessId: DETAILING_BUSINESS_ID, phone: victim, source: "test", reason: "seed" });
    const forgedStart = await inboundPost(
      signedInbound({ From: victim, Body: "START", MessageSid: "SM_forge2", To: "+19025550101" }, "wrong-token"),
    );
    expect(forgedStart.status).toBe(403);
    expect(await isSuppressed(DETAILING_BUSINESS_ID, victim)).toBe(true);
  });

  it("never cross-contaminates personalization between recipients", async () => {
    const sarahPhone = freshPhone();
    const mikePhone = freshPhone();
    const campaign = await readyCampaign(
      [
        validRow({ phone_e164: sarahPhone, first_name: "Sarah", source_customer_id: "XM-1" }),
        validRow({ phone_e164: mikePhone, first_name: "Mike", source_customer_id: "XM-2" }),
      ],
      "Xcontam",
    );
    mockSmsProvider.reset();
    await startSending({ campaignId: campaign.id, confirmation: "SEND 2", actor: ACTOR });
    const toSarah = mockSmsProvider.sends.find((s) => s.to === sarahPhone)!;
    const toMike = mockSmsProvider.sends.find((s) => s.to === mikePhone)!;
    expect(toSarah.body).toContain("Hey Sarah,");
    expect(toSarah.body).not.toContain("Mike");
    expect(toMike.body).toContain("Hey Mike,");
    expect(toMike.body).not.toContain("Sarah");
  });

  it("blocks expired campaigns at start even when fully approved", async () => {
    const campaign = await readyCampaign([validRow({ source_customer_id: "EX-1" })], "ExpiredStart");
    const db = await getDb();
    await db.update(campaigns).set({ offerExpiresAt: new Date("2020-01-01") }).where(eq(campaigns.id, campaign.id));
    await expect(startSending({ campaignId: campaign.id, confirmation: "SEND 1", actor: ACTOR })).rejects.toMatchObject({
      code: "EXPIRY",
    });
  });

  it("detects body-hash and template drift, not just eligibility drift", async () => {
    const campaign = await readyCampaign(
      [validRow({ source_customer_id: "TD-1" }), validRow({ source_customer_id: "TD-2" })],
      "TemplateDrift",
    );
    const db = await getDb();
    const rows = await db.select().from(campaignRecipients).where(eq(campaignRecipients.campaignId, campaign.id));
    await db
      .update(campaignRecipients)
      .set({ renderedBodyHash: "tampered" })
      .where(eq(campaignRecipients.id, rows[0].id));
    await expect(startSending({ campaignId: campaign.id, confirmation: "SEND 2", actor: ACTOR })).rejects.toMatchObject({
      code: "MANIFEST_DRIFT",
    });
  });

  it("refuses to resolve recipients that are not reconciliation-required", async () => {
    const campaign = await readyCampaign([validRow({ source_customer_id: "RR-1" })], "ResolveGuard");
    const db = await getDb();
    const [row] = await db.select().from(campaignRecipients).where(eq(campaignRecipients.campaignId, campaign.id));
    await expect(resolveRecipient({ campaignId: campaign.id, recipientId: row.id, actor: ACTOR })).rejects.toMatchObject({
      code: "BAD_STATE",
    });
  });

  it("locks imports once any recipient leaves pending", async () => {
    const campaign = await readyCampaign(
      [validRow({ source_customer_id: "IL-1" }), validRow({ source_customer_id: "IL-2" })],
      "ImportLock",
    );
    mockSmsProvider.reset();
    await startSending({ campaignId: campaign.id, confirmation: "SEND 2", actor: ACTOR, batchSize: 1 });
    await expect(
      importRecipients({ campaignId: campaign.id, csvText: buildCsv([validRow()]), filename: "x.csv", actor: ACTOR }),
    ).rejects.toMatchObject({ code: "IMPORT_LOCKED" });
    expect(submitForReview).toBeDefined();
  });
});
