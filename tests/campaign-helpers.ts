import { DETAILING_BUSINESS_ID } from "@/lib/business/ids";
import { createCampaign, importRecipients, submitForReview } from "@/lib/campaigns/service";

export const ACTOR = { id: "user-alex", email: "alex@example.test", name: "Alex" };
// Campaign approval requires a different approver than the creator when
// another approver-capable member exists (separation of duties).
export const APPROVER = { id: "user-sam", email: "sam@example.test", name: "Sam" };

export const CSV_HEADER =
  "schema_version,source_customer_id,first_name,phone_e164,last_visit_at,cohort,template_key,consent_basis,consent_reference_at,eligibility,review_note";

let phoneCounter = 0;

export function freshPhone() {
  phoneCounter += 1;
  return `+1902${String(4100000 + phoneCounter * 7).padStart(7, "0")}`;
}

export function csvLine(cells: Array<string | null | undefined>) {
  return cells
    .map((cell) => {
      const value = cell ?? "";
      return /[",\n]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value;
    })
    .join(",");
}

export function daysAgo(n: number) {
  return new Date(Date.now() - n * 86_400_000).toISOString().slice(0, 10);
}

export function daysAhead(n: number) {
  return new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10);
}

export function validRow(overrides: Record<string, string> = {}) {
  const base: Record<string, string> = {
    schema_version: "1",
    source_customer_id: `CUST-${Math.floor(Math.random() * 1e9)}`,
    first_name: "Sarah",
    phone_e164: freshPhone(),
    last_visit_at: daysAgo(60),
    cohort: "2026",
    template_key: "recent_clients",
    consent_basis: "existing_business_relationship",
    consent_reference_at: daysAgo(60),
    eligibility: "ready",
    review_note: "",
  };
  const merged = { ...base, ...overrides };
  return csvLine([
    merged.schema_version,
    merged.source_customer_id,
    merged.first_name,
    merged.phone_e164,
    merged.last_visit_at,
    merged.cohort,
    merged.template_key,
    merged.consent_basis,
    merged.consent_reference_at,
    merged.eligibility,
    merged.review_note,
  ]);
}

export function buildCsv(rows: string[]) {
  return [CSV_HEADER, ...rows].join("\n");
}

export async function seedCampaign(name = "Test campaign") {
  return createCampaign({ businessId: DETAILING_BUSINESS_ID, name, offerExpiryDate: daysAhead(400), actor: ACTOR });
}

export async function seedCampaignWithImport(rows: string[], name = "Test campaign") {
  const created = await seedCampaign(name);
  const result = await importRecipients({
    campaignId: created.id,
    csvText: buildCsv(rows),
    filename: "test.csv",
    actor: ACTOR,
  });
  await submitForReview(created.id, ACTOR);
  return { campaign: result.campaign, stats: result.stats };
}
