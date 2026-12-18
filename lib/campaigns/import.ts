import { parsePhoneNumberFromString } from "libphonenumber-js";
import { destinationRejection } from "@/lib/phone";
import { getPrimaryBusinessPhone } from "@/lib/business/access";
import { sha256Hex } from "@/lib/crypto";
import { sanitizeFirstName } from "@/lib/campaigns/render";
import { isSuppressed } from "@/lib/campaigns/suppression";
import { isTemplateKey, templateForCohort } from "@/lib/campaigns/templates";
import { CAMPAIGN_COHORTS, CONSENT_BASES } from "@/lib/campaigns/types";

export const IMPORT_SCHEMA_VERSION = "1";
export const IMPORT_MAX_ROWS = 5000;
export const IMPORT_MAX_CHARS = 512_000;

const REQUIRED_COLUMNS = [
  "schema_version",
  "source_customer_id",
  "first_name",
  "phone_e164",
  "last_visit_at",
  "cohort",
  "template_key",
  "consent_basis",
  "consent_reference_at",
  "eligibility",
  "review_note",
] as const;

const E164_STRICT = /^\+[1-9]\d{7,14}$/;
const MIN_DATE = new Date("2020-01-01T00:00:00Z");

export type ImportRecipient = {
  sourceCustomerId: string | null;
  originalFirstName: string | null;
  originalPhone: string | null;
  phoneE164: string;
  lastVisitAt: Date | null;
  cohort: string;
  templateKey: string;
  consentBasis: string | null;
  consentReferenceAt: Date | null;
  eligibility: "ready" | "review" | "excluded";
  reviewReason: string | null;
  reviewNote: string | null;
};

export type ImportIssue = { line: number; phone: string; error: string };

export type ImportStats = {
  rowCount: number;
  acceptedCount: number;
  reviewCount: number;
  excludedCount: number;
  duplicateCount: number;
  suppressedCount: number;
  invalidCount: number;
};

export type ValidatedImport = {
  checksum: string;
  stats: ImportStats;
  recipients: ImportRecipient[];
  issues: ImportIssue[];
};

export function checksumImport(text: string) {
  return sha256Hex(text.replace(/\r\n/g, "\n").trim());
}

// Minimal RFC-4180 reader: quoted fields, escaped quotes, embedded newlines.
// No dependency, no eval, bounded by IMPORT_MAX_*.
export function parseCsv(text: string): { headers: string[]; rows: string[][]; error: string | null } {
  const normalized = text.replace(/^\uFEFF/, "").replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let quoted = false;
  let i = 0;
  const pushField = () => {
    row.push(field);
    field = "";
  };
  const pushRow = () => {
    pushField();
    if (row.some((cell) => cell.trim() !== "")) rows.push(row);
    row = [];
  };
  while (i < normalized.length) {
    const char = normalized[i];
    if (quoted) {
      if (char === '"') {
        if (normalized[i + 1] === '"') {
          field += '"';
          i += 2;
        } else {
          quoted = false;
          i += 1;
        }
      } else {
        field += char;
        i += 1;
      }
    } else if (char === '"') {
      quoted = true;
      i += 1;
    } else if (char === ",") {
      pushField();
      i += 1;
    } else if (char === "\n") {
      pushRow();
      i += 1;
    } else {
      field += char;
      i += 1;
    }
  }
  if (quoted) return { headers: [], rows: [], error: "Unterminated quoted field." };
  pushRow();
  if (rows.length === 0) return { headers: [], rows: [], error: "Empty CSV." };
  return { headers: rows[0], rows: rows.slice(1), error: null };
}

function parseImportDate(raw: string): Date | null {
  const value = raw.trim();
  if (!value) return null;
  let date: Date;
  if (/^\d{4}-\d{2}-\d{2}$/.test(value)) date = new Date(`${value}T12:00:00Z`);
  else if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(value)) date = new Date(value);
  else return null;
  return Number.isNaN(date.getTime()) ? null : date;
}

function strictE164(raw: string): string | null {
  const value = raw.trim();
  if (!E164_STRICT.test(value)) return null;
  try {
    const parsed = parsePhoneNumberFromString(value);
    if (!parsed || !parsed.isValid()) return null;
    return parsed.number;
  } catch {
    return null;
  }
}

function defuseNote(raw: string): string {
  return raw
    .trim()
    .replace(/^[=+@\-+]+/, "")
    .trim()
    .slice(0, 500);
}

function isFormula(raw: string) {
  return /^[=+@]/.test(raw.trim()) || /^[-+]\d/.test(raw.trim());
}

type Classified = Omit<ImportRecipient, "eligibility" | "reviewReason" | "reviewNote"> & {
  sourceEligibility: string;
  sourceNote: string;
  line: number;
};

export async function validateCampaignImport(input: {
  csvText: string;
  offerExpiresAt: Date | null;
  businessId: string;
}): Promise<ValidatedImport> {
  const checksum = checksumImport(input.csvText);
  const stats: ImportStats = {
    rowCount: 0,
    acceptedCount: 0,
    reviewCount: 0,
    excludedCount: 0,
    duplicateCount: 0,
    suppressedCount: 0,
    invalidCount: 0,
  };
  const fail = (error: string): ValidatedImport => ({
    checksum,
    stats,
    recipients: [],
    issues: [{ line: 0, phone: "", error }],
  });
  if (input.csvText.length > IMPORT_MAX_CHARS) return fail("File exceeds 512KB.");
  const parsed = parseCsv(input.csvText);
  if (parsed.error) return fail(`Malformed CSV: ${parsed.error}`);
  const headerKeys = parsed.headers.map((h) => h.trim().toLowerCase());
  const nonEmpty = headerKeys.filter((h) => h !== "");
  const missing = REQUIRED_COLUMNS.filter((col) => !nonEmpty.includes(col));
  if (missing.length > 0) return fail(`Missing columns: ${missing.join(", ")}.`);
  const unknown = nonEmpty.filter((h) => !(REQUIRED_COLUMNS as readonly string[]).includes(h));
  if (unknown.length > 0) return fail(`Unexpected columns: ${unknown.join(", ")}.`);
  if (parsed.rows.length === 0) return fail("No data rows.");
  if (parsed.rows.length > IMPORT_MAX_ROWS) return fail(`Too many rows (max ${IMPORT_MAX_ROWS}).`);

  const indexOf = (name: string) => headerKeys.indexOf(name);
  const cell = (row: string[], name: string) => (row[indexOf(name)] ?? "").trim();
  const businessPhone = (await getPrimaryBusinessPhone(input.businessId)).phoneE164;
  const tomorrow = new Date(Date.now() + 24 * 60 * 60_000);
  const ebrFloor = input.offerExpiresAt
    ? new Date(input.offerExpiresAt.getFullYear() - 2, input.offerExpiresAt.getMonth(), input.offerExpiresAt.getDate())
    : null;

  const issues: ImportIssue[] = [];
  const byPhone = new Map<string, Classified[]>();
  for (let n = 0; n < parsed.rows.length; n += 1) {
    const row = parsed.rows[n];
    const line = n + 2;
    stats.rowCount += 1;
    if (row.some((c) => c.length > 1000)) {
      stats.invalidCount += 1;
      issues.push({ line, phone: cell(row, "phone_e164").slice(0, 32), error: "field_too_long" });
      continue;
    }
    const phone = strictE164(cell(row, "phone_e164"));
    if (!phone) {
      stats.invalidCount += 1;
      issues.push({ line, phone: cell(row, "phone_e164").slice(0, 32), error: "invalid_phone" });
      continue;
    }
    byPhone.set(
      phone,
      (byPhone.get(phone) ?? []).concat([
        {
          sourceCustomerId: cell(row, "source_customer_id") || null,
          originalFirstName: cell(row, "first_name").slice(0, 200) || null,
          originalPhone: cell(row, "phone_e164").slice(0, 32),
          phoneE164: phone,
          lastVisitAt: parseImportDate(cell(row, "last_visit_at")),
          cohort: cell(row, "cohort"),
          templateKey: cell(row, "template_key"),
          consentBasis: cell(row, "consent_basis") || null,
          consentReferenceAt: parseImportDate(cell(row, "consent_reference_at")),
          sourceEligibility: cell(row, "eligibility").toLowerCase(),
          sourceNote: cell(row, "review_note"),
          line,
        },
      ]),
    );
    // Stash raw strings needed for blank-vs-invalid distinctions.
    const group = byPhone.get(phone)!;
    (group[group.length - 1] as Classified & { raw: Record<string, string> }).raw = {
      schema: cell(row, "schema_version"),
      customer: cell(row, "source_customer_id"),
      visit: cell(row, "last_visit_at"),
      consent: cell(row, "consent_basis"),
      consentRef: cell(row, "consent_reference_at"),
      eligibility: cell(row, "eligibility"),
    };
  }

  const recipients: ImportRecipient[] = [];
  for (const group of byPhone.values()) {
    if (group.length > 1) {
      const withRaw = group as Array<Classified & { raw: Record<string, string> }>;
      const ids = new Set(withRaw.map((r) => (r.sourceCustomerId ?? "").toLowerCase()).filter(Boolean));
      const names = new Set(
        withRaw.map((r) => sanitizeFirstName(r.originalFirstName).firstName?.toLowerCase() ?? "").filter(Boolean),
      );
      const cohorts = new Set(withRaw.map((r) => r.cohort));
      stats.duplicateCount += group.length - 1;
      // The imported cohort is authoritative. Any disagreement (identity or
      // cohort) blocks the number for manual review; the app never picks a
      // winner and never changes a cohort.
      const conflict = ids.size > 1 || names.size > 1 || cohorts.size > 1;
      if (conflict) {
        const canonical = [...withRaw].sort((a, b) => visitRank(b) - visitRank(a))[0];
        const what =
          cohorts.size > 1 ? "cohorts" : ids.size > 1 ? "customer IDs" : "names";
        recipients.push({
          ...stripRaw(canonical),
          eligibility: "review",
          reviewReason: cohorts.size > 1 ? "conflicting_cohort" : "conflicting_identity",
          reviewNote: `Same number appears ${group.length}x with different ${what}. Manual review required; cohort left unchanged.`,
        });
        stats.reviewCount += 1;
        continue;
      }
      // Unambiguous same person in one cohort: newest visit wins. Cohort and
      // template are preserved exactly as imported.
      const canonical = [...withRaw].sort((a, b) => visitRank(b) - visitRank(a))[0];
      const classified = await classifyRow(canonical, {
        businessId: input.businessId,
        businessPhone,
        tomorrow,
        ebrFloor,
        stats,
      });
      if (classified) recipients.push(classified);
      continue;
    }
    const classified = await classifyRow(group[0] as Classified & { raw: Record<string, string> }, {
      businessId: input.businessId,
      businessPhone,
      tomorrow,
      ebrFloor,
      stats,
    });
    if (classified) recipients.push(classified);
  }

  return { checksum, stats, recipients, issues: issues.slice(0, 100) };
}

function visitRank(row: Classified) {
  return row.lastVisitAt ? row.lastVisitAt.getTime() : -1;
}

function stripRaw(row: Classified & { raw?: Record<string, string> }): Omit<ImportRecipient, "eligibility" | "reviewReason" | "reviewNote"> {
  return {
    sourceCustomerId: row.sourceCustomerId,
    originalFirstName: row.originalFirstName,
    originalPhone: row.originalPhone,
    phoneE164: row.phoneE164,
    lastVisitAt: row.lastVisitAt,
    cohort: row.cohort,
    templateKey: row.templateKey,
    consentBasis: row.consentBasis,
    consentReferenceAt: row.consentReferenceAt,
  };
}

async function classifyRow(
  row: Classified & { raw: Record<string, string> },
  ctx: { businessId: string; businessPhone: string; tomorrow: Date; ebrFloor: Date | null; stats: ImportStats },
): Promise<ImportRecipient | null> {
  const base = stripRaw(row);
  const out = (eligibility: ImportRecipient["eligibility"], reviewReason: string | null, reviewNote: string | null = null) => {
    if (eligibility === "ready") ctx.stats.acceptedCount += 1;
    else if (eligibility === "review") ctx.stats.reviewCount += 1;
    else ctx.stats.excludedCount += 1;
    return { ...base, eligibility, reviewReason, reviewNote };
  };
  const note = row.sourceNote ? defuseNote(row.sourceNote) : null;

  if (row.raw.schema !== IMPORT_SCHEMA_VERSION) return out("excluded", "unsupported_schema");
  if (isFormula(row.raw.customer) || row.raw.customer.length > 64) return out("excluded", "invalid_customer_id");
  if (row.phoneE164 === ctx.businessPhone) return out("excluded", "self_number");
  if (destinationRejection(row.phoneE164)) return out("excluded", "destination_not_allowed");
  if (!(CAMPAIGN_COHORTS as readonly string[]).includes(row.cohort)) return out("excluded", "unsupported_cohort");
  if (!isTemplateKey(row.templateKey)) return out("excluded", "unsupported_template");
  if (templateForCohort(row.cohort) !== row.templateKey) return out("excluded", "cohort_template_mismatch");
  if (!["ready", "review", "excluded"].includes(row.sourceEligibility)) return out("excluded", "invalid_eligibility");
  if (row.sourceEligibility === "excluded") return out("excluded", "excluded_by_source", note);
  if (row.raw.visit && !row.lastVisitAt) return out("excluded", "invalid_date");
  if (row.lastVisitAt && (row.lastVisitAt < MIN_DATE || row.lastVisitAt > ctx.tomorrow)) {
    return out("excluded", "invalid_date");
  }
  if (!row.consentBasis || !(CONSENT_BASES as readonly string[]).includes(row.consentBasis)) {
    return out("excluded", "missing_consent");
  }
  if (row.raw.consentRef && !row.consentReferenceAt) return out("excluded", "invalid_consent_reference");
  if (row.consentReferenceAt && row.consentReferenceAt > ctx.tomorrow) return out("excluded", "invalid_consent_reference");
  if (row.consentBasis === "existing_business_relationship" && ctx.ebrFloor && row.consentReferenceAt && row.consentReferenceAt < ctx.ebrFloor) {
    return out("excluded", "consent_expired");
  }

  // Suppression overrides everything else for otherwise-valid rows. Importing
  // NEVER clears a suppression; it only routes the number to excluded.
  if (await isSuppressed(ctx.businessId, row.phoneE164)) {
    ctx.stats.suppressedCount += 1;
    return { ...base, eligibility: "excluded", reviewReason: "suppressed", reviewNote: "Number is on the SMS suppression list." };
  }

  if (row.sourceEligibility === "review") return out("review", "flagged_by_source", note);
  if (!row.sourceCustomerId) return out("review", "missing_customer_id", note);
  if (!row.lastVisitAt) return out("review", "missing_visit_date", note);
  if (!row.consentReferenceAt) return out("review", "missing_consent_reference", note);
  return out("ready", null, note);
}
