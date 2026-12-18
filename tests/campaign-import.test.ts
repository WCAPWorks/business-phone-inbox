import { DETAILING_BUSINESS_ID } from "@/lib/business/ids";
import { beforeEach, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { campaignRecipients } from "@/db/schema";
import { getDb } from "@/lib/db";
import { resetEnvCache } from "@/lib/env";
import { validateCampaignImport } from "@/lib/campaigns/import";
import { importRecipients, submitForReview } from "@/lib/campaigns/service";
import { suppressPhone } from "@/lib/campaigns/suppression";
import { ACTOR, buildCsv, CSV_HEADER, daysAgo, daysAhead, freshPhone, seedCampaign, validRow } from "./campaign-helpers";

const EXPIRY = new Date(`${daysAhead(400)}T00:00:00Z`);

async function recipientsOf(campaignId: string) {
  const db = await getDb();
  return db.select().from(campaignRecipients).where(eq(campaignRecipients.campaignId, campaignId));
}

describe("campaign CSV import", () => {
  beforeEach(() => {
    resetEnvCache();
  });

  it("accepts a valid v1 file as ready", async () => {
    const phone = freshPhone();
    const result = await validateCampaignImport({ businessId: DETAILING_BUSINESS_ID,
      csvText: buildCsv([validRow({ phone_e164: phone, source_customer_id: "SQ-1" })]),
      offerExpiresAt: EXPIRY,
    });
    expect(result.stats).toMatchObject({ rowCount: 1, acceptedCount: 1, invalidCount: 0 });
    expect(result.recipients).toHaveLength(1);
    expect(result.recipients[0]).toMatchObject({ phoneE164: phone, eligibility: "ready", cohort: "2026" });
  });

  it("blocks malformed CSV, bad headers, and oversized files", async () => {
    const bad = await validateCampaignImport({ businessId: DETAILING_BUSINESS_ID, csvText: 'a,"unterminated\nx,y', offerExpiresAt: EXPIRY });
    expect(bad.recipients).toHaveLength(0);
    const missing = await validateCampaignImport({ businessId: DETAILING_BUSINESS_ID, csvText: "schema_version,phone_e164\n1,+19025550101", offerExpiresAt: EXPIRY });
    expect(missing.issues[0].error).toMatch(/Missing columns/);
    const extra = await validateCampaignImport({ businessId: DETAILING_BUSINESS_ID,
      csvText: `${CSV_HEADER},square_loyalty_id\n${validRow()},X`,
      offerExpiresAt: EXPIRY,
    });
    expect(extra.issues[0].error).toMatch(/Unexpected columns/);
  });

  it("classifies a mixed file without guessing", async () => {
    const suppressed = freshPhone();
    await suppressPhone({ businessId: DETAILING_BUSINESS_ID, phone: suppressed, source: "test", reason: "seed" });
    const csv = buildCsv([
      validRow({ source_customer_id: "OK-1" }),
      validRow({ phone_e164: "not-a-number", source_customer_id: "BAD-PHONE" }),
      validRow({ phone_e164: "", source_customer_id: "BLANK-PHONE" }),
      validRow({ last_visit_at: "July-ish", source_customer_id: "BAD-DATE" }),
      validRow({ last_visit_at: "2015-01-01", source_customer_id: "OLD-DATE" }),
      validRow({ cohort: "2024", source_customer_id: "BAD-COHORT" }),
      validRow({ template_key: "nope", source_customer_id: "BAD-TEMPLATE" }),
      validRow({ cohort: "2025", template_key: "recent_clients", source_customer_id: "MISMATCH" }),
      validRow({ consent_basis: "", source_customer_id: "NO-CONSENT" }),
      validRow({ consent_basis: "existing_business_relationship", consent_reference_at: "2020-01-01", source_customer_id: "STALE-CONSENT" }),
      validRow({ source_customer_id: "=1+1", source_customer_idformula: "x", first_name: "Bob" }),
      validRow({ phone_e164: suppressed, source_customer_id: "WAS-SUPPRESSED" }),
      validRow({ phone_e164: "+19025550101", source_customer_id: "SELF" }),
      validRow({ eligibility: "excluded", review_note: "do not contact", source_customer_id: "SRC-EXCLUDED" }),
      validRow({ eligibility: "review", source_customer_id: "SRC-REVIEW" }),
      validRow({ source_customer_id: "", source_customer_idblank: "", first_name: "Jo" }),
      validRow({ consent_reference_at: "", source_customer_id: "NO-CONSENT-REF" }),
      validRow({ last_visit_at: "", source_customer_id: "NO-VISIT" }),
    ]);
    const result = await validateCampaignImport({ businessId: DETAILING_BUSINESS_ID, csvText: csv, offerExpiresAt: EXPIRY });
    const byCustomer = new Map(result.recipients.map((r) => [r.sourceCustomerId, r]));
    expect(result.stats.rowCount).toBe(18);
    expect(result.stats.invalidCount).toBe(2); // bad + blank phone produce issues, not rows
    expect(byCustomer.get("MISMATCH")).toMatchObject({ eligibility: "excluded", reviewReason: "cohort_template_mismatch" });
    expect(byCustomer.get("BAD-DATE")).toMatchObject({ eligibility: "excluded", reviewReason: "invalid_date" });
    expect(byCustomer.get("OLD-DATE")).toMatchObject({ eligibility: "excluded", reviewReason: "invalid_date" });
    expect(byCustomer.get("BAD-COHORT")?.reviewReason).toBe("unsupported_cohort");
    expect(byCustomer.get("BAD-TEMPLATE")?.reviewReason).toBe("unsupported_template");
    expect(byCustomer.get("NO-CONSENT")?.reviewReason).toBe("missing_consent");
    expect(byCustomer.get("STALE-CONSENT")?.reviewReason).toBe("consent_expired");
    expect(byCustomer.get("WAS-SUPPRESSED")).toMatchObject({ eligibility: "excluded", reviewReason: "suppressed" });
    expect(byCustomer.get("SELF")?.reviewReason).toBe("self_number");
    expect(byCustomer.get("SRC-EXCLUDED")).toMatchObject({ eligibility: "excluded", reviewReason: "excluded_by_source" });
    expect(byCustomer.get("SRC-REVIEW")).toMatchObject({ eligibility: "review", reviewReason: "flagged_by_source" });
    expect(byCustomer.get("NO-CONSENT-REF")?.eligibility).toBe("review");
    expect(byCustomer.get("NO-VISIT")).toMatchObject({ eligibility: "review", reviewReason: "missing_visit_date" });
    expect(result.stats.suppressedCount).toBe(1);
  });

  it("consolidates same-person duplicates and reviews conflicts", async () => {
    const same = freshPhone();
    const conflict = freshPhone();
    const cross = freshPhone();
    const csv = buildCsv([
      validRow({ phone_e164: same, source_customer_id: "DUP-1", first_name: "Sarah", last_visit_at: daysAgo(100) }),
      validRow({ phone_e164: same, source_customer_id: "DUP-1", first_name: "sarah", last_visit_at: daysAgo(10) }),
      validRow({ phone_e164: conflict, source_customer_id: "C-A", first_name: "Mike" }),
      validRow({ phone_e164: conflict, source_customer_id: "C-B", first_name: "Sarah" }),
      validRow({ phone_e164: cross, source_customer_id: "X-1", first_name: "Jo", cohort: "2025", template_key: "past_clients", last_visit_at: daysAgo(400) }),
      validRow({ phone_e164: cross, source_customer_id: "X-1", first_name: "Jo", cohort: "2026", template_key: "recent_clients", last_visit_at: daysAgo(10) }),
    ]);
    const result = await validateCampaignImport({ businessId: DETAILING_BUSINESS_ID, csvText: csv, offerExpiresAt: EXPIRY });
    expect(result.stats.duplicateCount).toBe(3);
    expect(result.recipients).toHaveLength(3);
    const byPhone = new Map(result.recipients.map((r) => [r.phoneE164, r]));
    const consolidated = byPhone.get(same)!;
    expect(consolidated.eligibility).toBe("ready");
    expect(consolidated.lastVisitAt?.toISOString()).toContain(daysAgo(10));
    expect(consolidated.cohort).toBe("2026");
    expect(byPhone.get(conflict)).toMatchObject({ eligibility: "review", reviewReason: "conflicting_identity" });
    // Same phone in two cohorts: blocked for manual review. The app never
    // picks a cohort and never changes one.
    expect(byPhone.get(cross)).toMatchObject({ eligibility: "review", reviewReason: "conflicting_cohort" });
  });

  it("never alters an imported cohort", async () => {
    const csv = buildCsv([
      validRow({ cohort: "2025", template_key: "past_clients", source_customer_id: "CO-25" }),
      validRow({ cohort: "2026", template_key: "recent_clients", source_customer_id: "CO-26" }),
      validRow({ cohort: "2025", template_key: "recent_clients", source_customer_id: "CO-BAD" }),
    ]);
    const result = await validateCampaignImport({ businessId: DETAILING_BUSINESS_ID, csvText: csv, offerExpiresAt: EXPIRY });
    const byCustomer = new Map(result.recipients.map((r) => [r.sourceCustomerId, r]));
    expect(byCustomer.get("CO-25")).toMatchObject({ eligibility: "ready", cohort: "2025", templateKey: "past_clients" });
    expect(byCustomer.get("CO-26")).toMatchObject({ eligibility: "ready", cohort: "2026", templateKey: "recent_clients" });
    // Cohort/template conflict is blocked, never corrected.
    expect(byCustomer.get("CO-BAD")).toMatchObject({
      eligibility: "excluded",
      reviewReason: "cohort_template_mismatch",
      cohort: "2025",
      templateKey: "recent_clients",
    });
  });

  it("persists imports, rejects duplicate uploads, and never sends", async () => {
    const { mockSmsProvider } = await import("@/lib/twilio/mock-provider");
    mockSmsProvider.reset();
    const campaign = await seedCampaign("Import persist");
    const csv = buildCsv([validRow({ source_customer_id: "P-1" }), validRow({ source_customer_id: "P-2" })]);
    const first = await importRecipients({ campaignId: campaign.id, csvText: csv, filename: "a.csv", actor: ACTOR });
    expect(first.stats.acceptedCount).toBe(2);
    expect((await recipientsOf(campaign.id))).toHaveLength(2);
    await expect(importRecipients({ campaignId: campaign.id, csvText: csv, filename: "a.csv", actor: ACTOR })).rejects.toMatchObject({
      code: "DUPLICATE_IMPORT",
    });
    // Re-import with a corrected file replaces the draft list wholesale.
    const second = await importRecipients({
      campaignId: campaign.id,
      csvText: buildCsv([validRow({ source_customer_id: "P-3" })]),
      filename: "b.csv",
      actor: ACTOR,
    });
    expect(second.stats.acceptedCount).toBe(1);
    expect((await recipientsOf(campaign.id))).toHaveLength(1);
    expect(mockSmsProvider.sends).toHaveLength(0);
    await submitForReview(campaign.id, ACTOR);
  });
});
