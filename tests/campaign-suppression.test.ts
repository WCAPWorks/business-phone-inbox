import { DETAILING_BUSINESS_ID, DETAILING_PHONE_E164 } from "@/lib/business/ids";
import { beforeEach, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { conversations, suppressionEvents } from "@/db/schema";
import { getDb } from "@/lib/db";
import { resetEnvCache } from "@/lib/env";
import { handleInboundSms } from "@/lib/messages/inbound";
import { getSuppression, isSuppressed, suppressPhone, unsuppressPhone } from "@/lib/campaigns/suppression";
import { mockSmsProvider } from "@/lib/twilio/mock-provider";
import { setSmsProviderForTests } from "@/lib/twilio/provider";
import { ACTOR, buildCsv, freshPhone, seedCampaign, validRow } from "./campaign-helpers";
import { importRecipients } from "@/lib/campaigns/service";

let sidCounter = 0;
function inbound(from: string, body: string, extra: Record<string, string> = {}) {
  sidCounter += 1;
  return handleInboundSms({
    From: from,
    To: DETAILING_PHONE_E164,
    Body: body,
    MessageSid: `SM_inbound_${sidCounter}_${Date.now()}`,
    ...extra,
  });
}

async function eventCount(phone: string) {
  const db = await getDb();
  const rows = await db.select().from(suppressionEvents).where(eq(suppressionEvents.phoneE164, phone));
  return rows;
}

async function conversationOf(phone: string) {
  const db = await getDb();
  const [row] = await db.select().from(conversations).where(eq(conversations.remotePhoneE164, phone)).limit(1);
  return row ?? null;
}

describe("campaign suppression", () => {
  beforeEach(() => {
    mockSmsProvider.reset();
    setSmsProviderForTests(mockSmsProvider);
    resetEnvCache();
  });

  it("suppresses on STOP variants and provider OptOutType", async () => {
    const phones = [freshPhone(), freshPhone(), freshPhone(), freshPhone(), freshPhone()];
    await inbound(phones[0], "STOP");
    await inbound(phones[1], "stop");
    await inbound(phones[2], "  stop  ");
    await inbound(phones[3], "UNSUBSCRIBE");
    await inbound(phones[4], "You have been unsubscribed", { OptOutType: "STOP" });
    for (const phone of phones) {
      expect(await isSuppressed(DETAILING_BUSINESS_ID, phone)).toBe(true);
      expect((await conversationOf(phone))?.optedOutAt).toBeTruthy();
    }
  });

  it("does not suppress ordinary conversation", async () => {
    const phone = freshPhone();
    await inbound(phone, "Can we stop by tomorrow morning?");
    await inbound(phone, "YES");
    await inbound(phone, "Please cancel my Tuesday booking and rebook Friday?");
    expect(await isSuppressed(DETAILING_BUSINESS_ID, phone)).toBe(false);
    expect(await getSuppression(DETAILING_BUSINESS_ID, phone)).toBeNull();
  });

  it("re-opts in only on explicit START signals", async () => {
    const viaProvider = freshPhone();
    const viaKeyword = freshPhone();
    await suppressPhone({ businessId: DETAILING_BUSINESS_ID, phone: viaProvider, source: "test", reason: "seed" });
    await suppressPhone({ businessId: DETAILING_BUSINESS_ID, phone: viaKeyword, source: "test", reason: "seed" });
    await inbound(viaProvider, "You are now opted in", { OptOutType: "START" });
    await inbound(viaKeyword, "START");
    expect(await isSuppressed(DETAILING_BUSINESS_ID, viaProvider)).toBe(false);
    expect(await isSuppressed(DETAILING_BUSINESS_ID, viaKeyword)).toBe(false);
    // START clears the legacy conversation opt-out too (previously a bug).
    expect((await conversationOf(viaProvider))?.optedOutAt).toBeNull();
    // A lone YES never infers re-consent.
    const staysOut = freshPhone();
    await suppressPhone({ businessId: DETAILING_BUSINESS_ID, phone: staysOut, source: "test", reason: "seed" });
    await inbound(staysOut, "YES");
    expect(await isSuppressed(DETAILING_BUSINESS_ID, staysOut)).toBe(true);
  });

  it("is idempotent across duplicate webhook deliveries", async () => {
    const phone = freshPhone();
    const params = { From: phone, To: DETAILING_PHONE_E164, Body: "STOP", MessageSid: `SM_dup_${Date.now()}` };
    const first = await handleInboundSms({ ...params });
    const second = await handleInboundSms({ ...params });
    expect(first.stored).toBe(true);
    expect(second.duplicate).toBe(true);
    expect(await isSuppressed(DETAILING_BUSINESS_ID, phone)).toBe(true);
    expect((await eventCount(phone))).toHaveLength(1);
  });

  it("keeps the full opt-out/opt-in audit trail", async () => {
    const phone = freshPhone();
    await suppressPhone({ businessId: DETAILING_BUSINESS_ID, phone, source: "twilio_optout", reason: "STOP" });
    await unsuppressPhone({ businessId: DETAILING_BUSINESS_ID, phone, source: "twilio_optin", reason: "START" });
    await suppressPhone({ businessId: DETAILING_BUSINESS_ID, phone, source: "keyword_fallback", reason: "STOP again" });
    const events = await eventCount(phone);
    expect(events.map((e) => e.event)).toEqual(["suppressed", "unsuppressed", "suppressed"]);
    expect(await isSuppressed(DETAILING_BUSINESS_ID, phone)).toBe(true);
  });

  it("excludes suppressed numbers on re-import without clearing suppression", async () => {
    const phone = freshPhone();
    await suppressPhone({ businessId: DETAILING_BUSINESS_ID, phone, source: "test", reason: "seed" });
    const campaign = await seedCampaign("Reimport");
    const result = await importRecipients({
      campaignId: campaign.id,
      csvText: buildCsv([validRow({ phone_e164: phone, source_customer_id: "RI-1" })]),
      filename: "re.csv",
      actor: ACTOR,
    });
    expect(result.stats.suppressedCount).toBe(1);
    expect(await isSuppressed(DETAILING_BUSINESS_ID, phone)).toBe(true);
  });

  it("backfills legacy conversation opt-outs into the suppression list", async () => {
    const phone = freshPhone();
    await inbound(phone, "hello there");
    const db = await getDb();
    await db
      .update(conversations)
      .set({ optedOutAt: new Date(), optOutType: "provider" })
      .where(eq(conversations.remotePhoneE164, phone));
    expect(await isSuppressed(DETAILING_BUSINESS_ID, phone)).toBe(true);
    const row = await getSuppression(DETAILING_BUSINESS_ID, phone);
    expect(row?.source).toBe("backfill_conversation_optout");
  });
});
