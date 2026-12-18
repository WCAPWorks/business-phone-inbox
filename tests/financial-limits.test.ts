import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { campaignRecipients } from "@/db/schema";
import { DETAILING_BUSINESS_ID } from "@/lib/business/ids";
import {
  approveCampaign,
  confirmCompliance,
  getCampaignOrThrow,
  testSendCampaign,
} from "@/lib/campaigns/service";
import { startSending } from "@/lib/campaigns/sender";
import { suppressPhone, unsuppressPhone } from "@/lib/campaigns/suppression";
import { newId } from "@/lib/crypto";
import { getDb } from "@/lib/db";
import { resetEnvCache } from "@/lib/env";
import { assertSendRateLimit, RateLimitError } from "@/lib/security/rate-limit";
import { mockSmsProvider } from "@/lib/twilio/mock-provider";
import { setSmsProviderForTests } from "@/lib/twilio/provider";
import { ACTOR, APPROVER, freshPhone, seedCampaignWithImport, validRow } from "./campaign-helpers";

const ENV_KEYS = [
  "SMS_RATE_LIMIT_PER_USER_PER_MINUTE",
  "SMS_RATE_LIMIT_PER_USER_PER_HOUR",
  "SMS_RATE_LIMIT_PER_RECIPIENT_PER_MINUTE",
  "SMS_RATE_LIMIT_GLOBAL_PER_DAY",
  "CAMPAIGN_MAX_SENDS_PER_DAY",
  "ALLOW_LIVE_SMS_CAMPAIGNS",
] as const;

function setEnv(key: string, value: string) {
  process.env[key] = value;
  resetEnvCache();
}

beforeEach(() => {
  mockSmsProvider.reset();
  setSmsProviderForTests(mockSmsProvider);
  process.env.ALLOW_LIVE_SMS_CAMPAIGNS = "true";
  resetEnvCache();
});

afterEach(() => {
  for (const key of ENV_KEYS) delete process.env[key];
  resetEnvCache();
  mockSmsProvider.reset();
});

async function approvedCampaign(rows: string[], name: string) {
  const { campaign } = await seedCampaignWithImport(rows, name);
  await approveCampaign(campaign.id, APPROVER);
  await confirmCompliance(campaign.id, ACTOR, true);
  return campaign;
}

describe("persistent send rate limiter", () => {
  it("admits exactly the configured number under concurrent reservations", async () => {
    setEnv("SMS_RATE_LIMIT_PER_USER_PER_MINUTE", "3");
    setEnv("SMS_RATE_LIMIT_PER_USER_PER_HOUR", "100");
    setEnv("SMS_RATE_LIMIT_PER_RECIPIENT_PER_MINUTE", "100");
    setEnv("SMS_RATE_LIMIT_GLOBAL_PER_DAY", "1000");

    const userId = `user-concurrency-${newId()}`;
    const conversationId = newId();
    const results = await Promise.allSettled(
      Array.from({ length: 10 }, () => assertSendRateLimit(userId, conversationId)),
    );

    const fulfilled = results.filter((r) => r.status === "fulfilled");
    const rejected = results.filter(
      (r): r is PromiseRejectedResult => r.status === "rejected" && r.reason instanceof RateLimitError,
    );
    expect(fulfilled).toHaveLength(3);
    expect(rejected).toHaveLength(7);
  });
});

describe("campaign financial limits", () => {
  it("test sends respect the persistent per-user rate limit", async () => {
    setEnv("SMS_RATE_LIMIT_PER_USER_PER_MINUTE", "1");
    const campaign = await approvedCampaign([validRow()], "Rate limited test sends");

    const first = await testSendCampaign({ campaignId: campaign.id, to: freshPhone(), actor: ACTOR });
    expect(first.ok).toBe(true);
    expect(mockSmsProvider.sends).toHaveLength(1);

    await expect(
      testSendCampaign({ campaignId: campaign.id, to: freshPhone(), actor: ACTOR }),
    ).rejects.toMatchObject({ code: "RATE_LIMIT" });
    expect(mockSmsProvider.sends).toHaveLength(1);
  });

  it("test sends respect opt-out suppression", async () => {
    const campaign = await approvedCampaign([validRow()], "Suppressed test sends");
    const blockedNumber = freshPhone();
    await suppressPhone({
      businessId: DETAILING_BUSINESS_ID,
      phone: blockedNumber,
      reason: "financial limits test",
      source: "manual",
    });
    try {
      await expect(
        testSendCampaign({ campaignId: campaign.id, to: blockedNumber, actor: ACTOR }),
      ).rejects.toMatchObject({ code: "SUPPRESSED" });
      expect(mockSmsProvider.sends).toHaveLength(0);
    } finally {
      await unsuppressPhone({
        businessId: DETAILING_BUSINESS_ID,
        phone: blockedNumber,
        reason: "financial limits test cleanup",
        source: "manual",
      });
    }
  });

  it("enforces the persistent daily campaign cap and pauses without sending the rest", async () => {
    setEnv("CAMPAIGN_MAX_SENDS_PER_DAY", "1");
    const campaign = await approvedCampaign(
      [validRow(), validRow()],
      "Daily campaign cap",
    );
    await testSendCampaign({ campaignId: campaign.id, to: freshPhone(), actor: ACTOR });
    const sendsBeforeStart = mockSmsProvider.sends.length;

    const batch = await startSending({
      campaignId: campaign.id,
      confirmation: "SEND 2",
      actor: ACTOR,
    });

    expect(batch.sent).toBe(1);
    expect(batch.reason).toContain("Daily campaign send limit");
    expect(mockSmsProvider.sends).toHaveLength(sendsBeforeStart + 1);

    const stored = await getCampaignOrThrow(campaign.id);
    expect(stored.status).toBe("paused");

    const db = await getDb();
    const rows = await db
      .select()
      .from(campaignRecipients)
      .where(eq(campaignRecipients.campaignId, campaign.id));
    expect(rows.filter((r) => r.sendStatus === "sent")).toHaveLength(1);
    expect(rows.filter((r) => r.sendStatus === "pending")).toHaveLength(1);
  });
});
