import { and, desc, eq, ilike, or, sql } from "drizzle-orm";
import { auditEvents, businessMemberships, businesses, campaignImports, campaignRecipients, campaigns } from "@/db/schema";
import { roleHasPermission } from "@/lib/business/permissions";
import { requireSmsPhone } from "@/lib/business/access";
import { newId, sha256Hex } from "@/lib/crypto";
import { getDb } from "@/lib/db";
import { getEnv } from "@/lib/env";
import {
  IMPORT_MAX_CHARS,
  checksumImport,
  validateCampaignImport,
} from "@/lib/campaigns/import";
import { assertSendableBody, hashBody, renderTemplateBody, sanitizeFirstName } from "@/lib/campaigns/render";
import { isSuppressed } from "@/lib/campaigns/suppression";
import { getTemplate } from "@/lib/campaigns/templates";
import { canTransitionCampaign, type CampaignStatus } from "@/lib/campaigns/types";
import { logInfo, logWarn } from "@/lib/logging";
import { destinationRejection, normalizeToE164, phonesMatch } from "@/lib/phone";
import { estimateSegments } from "@/lib/twilio/segmentation";
import {
  assertCampaignCreateRateLimit,
  assertCampaignImportRateLimit,
  assertSendRateLimit,
  RateLimitError,
} from "@/lib/security/rate-limit";

export function campaignError(code: string, message: string, status = 400) {
  return Object.assign(new Error(message), { code, status });
}

export async function writeCampaignAudit(input: {
  userId: string | null;
  action: string;
  targetId: string;
  outcome: string;
  businessId?: string | null;
}) {
  const db = await getDb();
  // Audit rows without a tenant break per-workspace correlation. Callers
  // may pass businessId; otherwise resolve it from the campaign row.
  let businessId = input.businessId ?? null;
  if (!businessId) {
    const [campaign] = await db.select({ businessId: campaigns.businessId }).from(campaigns)
      .where(eq(campaigns.id, input.targetId)).limit(1);
    businessId = campaign?.businessId ?? null;
  }
  await db.insert(auditEvents).values({
    id: newId(),
    businessId,
    userId: input.userId,
    action: input.action,
    targetType: "campaign",
    targetId: input.targetId,
    outcome: input.outcome,
    createdAt: new Date(),
  });
}

function tzOffsetMs(date: Date, timeZone: string) {
  const dtf = new Intl.DateTimeFormat("en-US", {
    timeZone,
    hour12: false,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
  const map: Record<string, string> = {};
  for (const part of dtf.formatToParts(date)) {
    if (part.type !== "literal") map[part.type] = part.value;
  }
  const asUtc = Date.UTC(
    Number(map.year),
    Number(map.month) - 1,
    Number(map.day),
    Number(map.hour === "24" ? "0" : map.hour),
    Number(map.minute),
    Number(map.second),
  );
  return asUtc - date.getTime();
}

// Final second of a YYYY-MM-DD day in the campaign timezone.
export function endOfDayInTz(dateStr: string, timeZone: string): Date {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateStr.trim());
  if (!match) throw campaignError("BAD_EXPIRY", "Offer expiry must be YYYY-MM-DD.");
  try {
    new Intl.DateTimeFormat("en-US", { timeZone });
  } catch {
    throw campaignError("BAD_TIMEZONE", "Unknown timezone.");
  }
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const probe = new Date(Date.UTC(year, month - 1, day + 1, 12));
  const offset = tzOffsetMs(probe, timeZone);
  const startNextDay = new Date(Date.UTC(year, month - 1, day + 1) - offset);
  return new Date(startNextDay.getTime() - 1000);
}

export function isCampaignExpired(campaign: { offerExpiresAt: Date | null }) {
  return Boolean(campaign.offerExpiresAt && Date.now() > campaign.offerExpiresAt.getTime());
}

export async function createCampaign(input: {
  businessId: string;
  name: string;
  brand?: string;
  bookingUrl?: string;
  offerExpiryDate?: string;
  timezone?: string;
  actor: { id: string; email: string };
}) {
  const name = input.name.trim().slice(0, 120);
  if (!name) throw campaignError("BAD_NAME", "Campaign name is required.");
  const timezone = (input.timezone ?? getEnv().APP_TIME_ZONE).trim() || getEnv().APP_TIME_ZONE;
  const bookingUrl = (input.bookingUrl ?? "").trim();
  if (bookingUrl) {
    let parsed: URL;
    try { parsed = new URL(bookingUrl); } catch { throw campaignError("BAD_BOOKING_URL", "Booking URL must be a valid URL."); }
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
      throw campaignError("BAD_BOOKING_URL", "Booking URL must start with https:// or http://.");
    }
  }
  const offerExpiresAt = input.offerExpiryDate ? endOfDayInTz(input.offerExpiryDate, timezone) : null;
  if (offerExpiresAt && offerExpiresAt.getTime() <= Date.now()) throw campaignError("ALREADY_EXPIRED", "Offer expiry is in the past.");
  try {
    await assertCampaignCreateRateLimit(input.actor.id, input.businessId);
  } catch (error) {
    if (error instanceof RateLimitError) throw campaignError("RATE_LIMIT", error.message, 429);
    throw error;
  }
  const db = await getDb();
  const [business] = await db.select({ name: businesses.name }).from(businesses).where(eq(businesses.id, input.businessId)).limit(1);
  const now = new Date();
  const id = newId();
  await db.insert(campaigns).values({
    id,
    businessId: input.businessId,
    name,
    brand: (input.brand ?? business?.name ?? "My Business").trim().slice(0, 80) || business?.name || "My Business",
    campaignType: "outreach",
    status: "draft",
    bookingUrl,
    offerExpiresAt,
    timezone,
    createdBy: input.actor.email,
    createdAt: now,
    updatedAt: now,
  });
  await writeCampaignAudit({ userId: input.actor.id, action: "campaign.create", targetId: id, outcome: "created" });
  return getCampaignOrThrow(id);
}

export async function getCampaignOrThrow(id: string, businessId?: string) {
  const db = await getDb();
  const filters = businessId ? and(eq(campaigns.id, id), eq(campaigns.businessId, businessId)) : eq(campaigns.id, id);
  const [row] = await db.select().from(campaigns).where(filters).limit(1);
  if (!row) throw campaignError("NOT_FOUND", "Campaign not found.", 404);
  return row;
}

export async function listCampaigns(businessId: string) {
  const db = await getDb();
  const rows = await db.select().from(campaigns).where(eq(campaigns.businessId, businessId)).orderBy(desc(campaigns.createdAt)).limit(100);
  const withCounts = await Promise.all(
    rows.map(async (row) => ({ ...row, counts: await recipientCounts(row.id) })),
  );
  return withCounts;
}

export async function recipientCounts(campaignId: string, businessId?: string) {
  if (businessId) await getCampaignOrThrow(campaignId, businessId);
  const db = await getDb();
  const raw = await db.execute(sql`
    SELECT eligibility, send_status, COUNT(*)::int AS n
    FROM campaign_recipients WHERE campaign_id = ${campaignId}
    GROUP BY eligibility, send_status
  `);
  const rows = (Array.isArray(raw) ? raw : ((raw as unknown as { rows?: unknown }).rows ?? [])) as Array<{
    eligibility: string;
    send_status: string;
    n: number;
  }>;
  const counts: Record<string, number> = {
    total: 0,
    ready: 0,
    review: 0,
    excluded: 0,
    suppressed: 0,
    pending: 0,
    sending: 0,
    sent: 0,
    delivered: 0,
    undelivered: 0,
    failed: 0,
    skippedSuppressed: 0,
    cancelled: 0,
    needsReconciliation: 0,
  };
  for (const row of rows) {
    const n = Number(row.n);
    counts.total += n;
    if (row.eligibility === "ready") counts.ready += n;
    else if (row.eligibility === "review") counts.review += n;
    else counts.excluded += n;
    if (row.send_status === "pending") counts.pending += n;
    else if (row.send_status === "sending") counts.sending += n;
    else if (row.send_status === "sent") counts.sent += n;
    else if (row.send_status === "delivered") counts.delivered += n;
    else if (row.send_status === "undelivered") counts.undelivered += n;
    else if (row.send_status === "failed") counts.failed += n;
    else if (row.send_status === "skipped_suppressed") {
      counts.skippedSuppressed += n;
      counts.suppressed += n;
    } else if (row.send_status === "cancelled") counts.cancelled += n;
    else if (row.send_status === "needs_reconciliation") counts.needsReconciliation += n;
  }
  return counts;
}

async function setStatus(campaignId: string, to: CampaignStatus, actor: { id: string; email: string }, extra: Partial<typeof campaigns.$inferInsert> = {}) {
  const campaign = await getCampaignOrThrow(campaignId);
  if (!canTransitionCampaign(campaign.status, to)) {
    throw campaignError("BAD_TRANSITION", `Cannot move campaign from ${campaign.status} to ${to}.`);
  }
  const db = await getDb();
  // Atomic transition: the status predicate is part of the UPDATE, so a
  // concurrent transition that wins the race makes this one fail cleanly.
  const updated = await db.update(campaigns)
    .set({ status: to, updatedAt: new Date(), ...extra })
    .where(and(eq(campaigns.id, campaignId), eq(campaigns.status, campaign.status)))
    .returning({ id: campaigns.id });
  if (!updated[0]) {
    const now = await getCampaignOrThrow(campaignId);
    throw campaignError("BAD_TRANSITION", `Cannot move campaign from ${now.status} to ${to}.`);
  }
  await writeCampaignAudit({ userId: actor.id, action: `campaign.${to}`, targetId: campaignId, outcome: `${campaign.status}->${to}` });
  return getCampaignOrThrow(campaignId);
}

export async function updateCampaignDraft(input: {
  id: string;
  businessId: string;
  actor: { id: string; email: string };
  patch: { name?: string; brand?: string; bookingUrl?: string | null; offerExpiryDate?: string | null };
}) {
  const campaign = await getCampaignOrThrow(input.id, input.businessId);
  if (campaign.status !== "draft") {
    throw campaignError("NOT_DRAFT", "Only a draft campaign can be edited. Send it back to draft first, or cancel it.", 409);
  }
  const db = await getDb();
  const setFields: Record<string, unknown> = { updatedAt: new Date() };
  if (input.patch.name !== undefined) {
    const name = input.patch.name.trim().slice(0, 120);
    if (!name) throw campaignError("BAD_NAME", "Campaign name is required.");
    setFields.name = name;
  }
  if (input.patch.brand !== undefined) {
    setFields.brand = input.patch.brand.trim().slice(0, 80) || "My Business";
  }
  if (input.patch.bookingUrl !== undefined) {
    const bookingUrl = (input.patch.bookingUrl ?? "").trim();
    if (bookingUrl) {
      let parsed: URL;
      try { parsed = new URL(bookingUrl); } catch { throw campaignError("BAD_BOOKING_URL", "Booking URL must be a valid URL."); }
      if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
        throw campaignError("BAD_BOOKING_URL", "Booking URL must start with https:// or http://.");
      }
    }
    setFields.bookingUrl = bookingUrl || null;
  }
  if (input.patch.offerExpiryDate !== undefined) {
    const timezone = campaign.timezone ?? getEnv().APP_TIME_ZONE;
    const offerExpiresAt = input.patch.offerExpiryDate ? endOfDayInTz(input.patch.offerExpiryDate, timezone) : null;
    if (offerExpiresAt && offerExpiresAt.getTime() <= Date.now()) {
      throw campaignError("ALREADY_EXPIRED", "Offer expiry is in the past.");
    }
    setFields.offerExpiresAt = offerExpiresAt;
  }
  const updated = await db.update(campaigns)
    .set(setFields)
    .where(and(eq(campaigns.id, input.id), eq(campaigns.status, "draft")))
    .returning({ id: campaigns.id });
  if (!updated[0]) {
    throw campaignError("NOT_DRAFT", "Only a draft campaign can be edited. Send it back to draft first, or cancel it.", 409);
  }
  // Brand or booking link changes alter every rendered message. Clear any
  // previously frozen renders so previews show the live renderer again and
  // approval re-freezes exactly what will send.
  if (input.patch.brand !== undefined || input.patch.bookingUrl !== undefined) {
    await db.update(campaignRecipients)
      .set({ renderedBody: null, renderedBodyHash: null, renderedFirstName: null, updatedAt: new Date() })
      .where(eq(campaignRecipients.campaignId, input.id));
  }
  await writeCampaignAudit({ userId: input.actor.id, action: "campaign.draft_edited", targetId: input.id, outcome: "ok" });
  return getCampaignOrThrow(input.id, input.businessId);
}

export async function deleteCampaign(input: {
  id: string;
  businessId: string;
  actor: { id: string; email: string };
}) {
  const campaign = await getCampaignOrThrow(input.id, input.businessId);
  if (campaign.status !== "draft" && campaign.status !== "cancelled") {
    throw campaignError("NOT_DELETABLE", "Only a draft or cancelled campaign can be deleted. Cancel it first.", 409);
  }
  const db = await getDb();
  await db.transaction(async (tx) => {
    // Lock the campaign row for the whole delete: concurrent transitions
    // (submit, approve, cancel) block on this lock, then recheck their
    // status predicates against the outcome instead of racing us.
    const [locked] = await tx
      .select({ status: campaigns.status })
      .from(campaigns)
      .where(and(eq(campaigns.id, input.id), eq(campaigns.businessId, input.businessId)))
      .for("update")
      .limit(1);
    if (!locked) throw campaignError("NOT_FOUND", "Campaign not found.", 404);
    if (locked.status !== "draft" && locked.status !== "cancelled") {
      throw campaignError("NOT_DELETABLE", "Only a draft or cancelled campaign can be deleted. Cancel it first.", 409);
    }
    // A campaign that transmitted anything keeps its historical record,
    // even after cancellation. "sending" and "needs_reconciliation" may
    // already have reached the provider, so they count as transmitted.
    const transmitted = await tx
      .select({ id: campaignRecipients.id })
      .from(campaignRecipients)
      .where(and(
        eq(campaignRecipients.campaignId, input.id),
        sql`${campaignRecipients.sendStatus} IN ('sent', 'sending', 'needs_reconciliation')`,
      ))
      .limit(1);
    if (transmitted[0]) {
      throw campaignError("ALREADY_SENT", "This campaign has already sent messages, so it cannot be deleted. Its history is kept.", 409);
    }
    await tx.delete(campaignImports).where(eq(campaignImports.campaignId, input.id));
    await tx.delete(campaignRecipients).where(eq(campaignRecipients.campaignId, input.id));
    await tx.delete(campaigns).where(eq(campaigns.id, input.id));
  });
  await writeCampaignAudit({ userId: input.actor.id, action: "campaign.deleted", targetId: input.id, outcome: "ok" });
  return { ok: true as const };
}

export async function submitForReview(campaignId: string, actor: { id: string; email: string }) {
  const campaign = await getCampaignOrThrow(campaignId);
  if (campaign.sourceRowCount === 0) throw campaignError("NO_IMPORT", "Import recipients before review.");
  return setStatus(campaignId, "review", actor);
}

export async function sendBackToDraft(campaignId: string, actor: { id: string; email: string }) {
  return setStatus(campaignId, "draft", actor);
}

// Manual send-back from approved, or automatic invalidation when the approved
// set no longer matches the frozen manifest.
export async function invalidateApproval(campaignId: string, actor: { id: string; email: string } | null, reason: string) {
  const campaign = await getCampaignOrThrow(campaignId);
  if (campaign.status !== "approved") return campaign;
  const db = await getDb();
  await db
    .update(campaigns)
    .set({
      status: "review",
      approvedBy: null,
      approvedAt: null,
      complianceConfirmedBy: null,
      complianceConfirmedAt: null,
      testSendStatus: null,
      testSendAt: null,
      testSendTo: null,
      testSendSid: null,
      manifestHash: null,
      manifestFrozenAt: null,
      updatedAt: new Date(),
    })
    .where(and(eq(campaigns.id, campaignId), eq(campaigns.status, "approved")));
  await writeCampaignAudit({
    userId: actor?.id ?? null,
    action: "campaign.invalidate",
    targetId: campaignId,
    outcome: reason,
  });
  logWarn("campaign.approval_invalidated", { campaignId, reason });
  return getCampaignOrThrow(campaignId);
}

export async function importRecipients(input: {
  campaignId: string;
  csvText: string;
  filename: string;
  actor: { id: string; email: string };
}) {
  const campaign = await getCampaignOrThrow(input.campaignId);
  if (campaign.status !== "draft" && campaign.status !== "review") {
    throw campaignError("IMPORT_LOCKED", "Imports are only allowed in draft or review. Send the campaign back to draft first.");
  }
  if (isCampaignExpired(campaign)) throw campaignError("EXPIRED", "Campaign offer has expired.");
  if (input.csvText.length > IMPORT_MAX_CHARS) throw campaignError("FILE_TOO_LARGE", "File exceeds 512KB.");
  try {
    await assertCampaignImportRateLimit(input.actor.id, input.campaignId);
  } catch (error) {
    if (error instanceof RateLimitError) throw campaignError("RATE_LIMIT", error.message, 429);
    throw error;
  }
  const db = await getDb();
  const touched = await db
    .select({ id: campaignRecipients.id })
    .from(campaignRecipients)
    .where(and(eq(campaignRecipients.campaignId, input.campaignId), sql`${campaignRecipients.sendStatus} <> 'pending'`))
    .limit(1);
  if (touched.length > 0) throw campaignError("IMPORT_LOCKED", "Recipients have already been sent. Imports are locked.");

  const checksum = checksumImport(input.csvText);
  const [dup] = await db
    .select({ id: campaignImports.id })
    .from(campaignImports)
    .where(and(eq(campaignImports.campaignId, input.campaignId), eq(campaignImports.checksum, checksum)))
    .limit(1);
  if (dup) throw campaignError("DUPLICATE_IMPORT", "This exact file was already imported for this campaign.");

  const validated = await validateCampaignImport({
    csvText: input.csvText,
    offerExpiresAt: campaign.offerExpiresAt,
    businessId: campaign.businessId,
  });
  if (validated.recipients.length === 0) {
    const first = validated.issues[0];
    throw campaignError("NO_VALID_ROWS", first ? `Import rejected: ${first.error}` : "Import has no valid rows.");
  }

  // Replace the draft list wholesale inside a locked transaction so a
  // concurrent approval or send start cannot be overwritten mid-import.
  const now = new Date();
  const rows = validated.recipients.map((r) => ({
    id: newId(),
    campaignId: input.campaignId,
    source: "csv_import",
    sourceCustomerId: r.sourceCustomerId,
    originalFirstName: r.originalFirstName,
    renderedFirstName: null as string | null,
    originalPhone: r.originalPhone,
    phoneE164: r.phoneE164,
    lastVisitAt: r.lastVisitAt,
    cohort: r.cohort,
    templateKey: r.templateKey,
    consentBasis: r.consentBasis,
    consentReferenceAt: r.consentReferenceAt,
    eligibility: r.eligibility,
    reviewReason: r.reviewReason,
    reviewNote: r.reviewNote,
    renderedBody: null as string | null,
    renderedBodyHash: null as string | null,
    sendStatus: "pending",
    createdAt: now,
    updatedAt: now,
  }));
  await db.transaction(async (tx) => {
    const [locked] = await tx
      .select({ status: campaigns.status })
      .from(campaigns)
      .where(eq(campaigns.id, input.campaignId))
      .for("update")
      .limit(1);
    if (!locked || (locked.status !== "draft" && locked.status !== "review")) {
      throw campaignError("IMPORT_LOCKED", "Imports are only allowed in draft or review. Send the campaign back to draft first.");
    }
    const lockedTouched = await tx
      .select({ id: campaignRecipients.id })
      .from(campaignRecipients)
      .where(and(eq(campaignRecipients.campaignId, input.campaignId), sql`${campaignRecipients.sendStatus} <> 'pending'`))
      .limit(1);
    if (lockedTouched.length > 0) {
      throw campaignError("IMPORT_LOCKED", "Recipients have already been sent. Imports are locked.");
    }
    const [lockedDup] = await tx
      .select({ id: campaignImports.id })
      .from(campaignImports)
      .where(and(eq(campaignImports.campaignId, input.campaignId), eq(campaignImports.checksum, checksum)))
      .limit(1);
    if (lockedDup) {
      throw campaignError("DUPLICATE_IMPORT", "This exact file was already imported for this campaign.");
    }
    await tx.delete(campaignRecipients).where(eq(campaignRecipients.campaignId, input.campaignId));
    for (let i = 0; i < rows.length; i += 250) {
      await tx.insert(campaignRecipients).values(rows.slice(i, i + 250));
    }
    await tx.insert(campaignImports).values({
      id: newId(),
      campaignId: input.campaignId,
      checksum,
      filename: input.filename.slice(0, 200),
      rowCount: validated.stats.rowCount,
      acceptedCount: validated.stats.acceptedCount,
      reviewCount: validated.stats.reviewCount,
      excludedCount: validated.stats.excludedCount,
      duplicateCount: validated.stats.duplicateCount,
      suppressedCount: validated.stats.suppressedCount,
      invalidCount: validated.stats.invalidCount,
      issues: validated.issues.length > 0 ? validated.issues : null,
      createdBy: input.actor.email,
      createdAt: now,
    });
    await tx
      .update(campaigns)
      .set({
        importChecksum: checksum,
        importFilename: input.filename.slice(0, 200),
        sourceRowCount: validated.stats.rowCount,
        updatedAt: now,
      })
      .where(eq(campaigns.id, input.campaignId));
  });
  await writeCampaignAudit({
    userId: input.actor.id,
    action: "campaign.import",
    targetId: input.campaignId,
    outcome: `ready=${validated.stats.acceptedCount} review=${validated.stats.reviewCount} excluded=${validated.stats.excludedCount} suppressed=${validated.stats.suppressedCount} invalid=${validated.stats.invalidCount} duplicates=${validated.stats.duplicateCount}`,
  });
  logInfo("campaign.imported", { campaignId: input.campaignId, total: rows.length });
  return { campaign: await getCampaignOrThrow(input.campaignId), stats: validated.stats, issues: validated.issues };
}

// The frozen manifest covers the exact sendable set plus template versions
// and campaign copy. Any drift refuses live sending.
export async function computeManifestHash(campaignId: string) {
  const campaign = await getCampaignOrThrow(campaignId);
  const db = await getDb();
  const ready = await db
    .select({
      phone: campaignRecipients.phoneE164,
      bodyHash: campaignRecipients.renderedBodyHash,
      templateKey: campaignRecipients.templateKey,
      cohort: campaignRecipients.cohort,
    })
    .from(campaignRecipients)
    .where(and(eq(campaignRecipients.campaignId, campaignId), eq(campaignRecipients.eligibility, "ready")));
  const lines = ready
    .map((r) => [r.phone, r.bodyHash ?? "", r.templateKey, r.cohort].join("|"))
    .sort();
  const templatePart = ["recent_clients", "past_clients"].map((key) => {
    const t = getTemplate(key);
    return `${key}:${sha256Hex(t.personalized)}:${sha256Hex(t.fallback)}`;
  });
  return sha256Hex(
    [...lines, `booking:${campaign.bookingUrl}`, `expiry:${campaign.offerExpiresAt?.toISOString() ?? ""}`, ...templatePart].join("\n"),
  );
}

export async function approveCampaign(campaignId: string, actor: { id: string; email: string }) {
  const campaign = await getCampaignOrThrow(campaignId);
  if (campaign.status !== "review") throw campaignError("BAD_TRANSITION", "Only campaigns in review can be approved.");
  // Separation of duties: neither the creator nor the latest importer may
  // approve the campaign when another active member could approve it instead.
  // Solo-operator businesses (sole approve-capable member) keep self-approval.
  const latest = await latestImport(campaignId);
  const actorEmail = actor.email.toLowerCase();
  const isCreator = Boolean(campaign.createdBy && campaign.createdBy.toLowerCase() === actorEmail);
  const isLatestImporter = Boolean(latest?.createdBy && latest.createdBy.toLowerCase() === actorEmail);
  if (isCreator || isLatestImporter) {
    const approvers = await (await getDb())
      .select({ role: businessMemberships.role, userId: businessMemberships.userId })
      .from(businessMemberships)
      .where(and(eq(businessMemberships.businessId, campaign.businessId), eq(businessMemberships.status, "active")));
    const othersCanApprove = approvers.some(
      (m) => m.userId !== actor.id && roleHasPermission(m.role, "approve_campaigns"),
    );
    if (othersCanApprove) {
      throw campaignError(
        "SELF_APPROVAL",
        isLatestImporter && !isCreator
          ? "The person who imported this recipient list cannot approve it when another approver is available."
          : "The person who created a campaign cannot approve it when another approver is available.",
        403,
      );
    }
  }
  if (isCampaignExpired(campaign)) throw campaignError("EXPIRED", "Campaign offer has expired.");
  const db = await getDb();
  // Last-minute opt-outs between import and approval are excluded, never sent.
  const candidates = await db
    .select()
    .from(campaignRecipients)
    .where(and(eq(campaignRecipients.campaignId, campaignId), eq(campaignRecipients.eligibility, "ready")));
  for (const row of candidates) {
    if (await isSuppressed(campaign.businessId, row.phoneE164)) {
      await db
        .update(campaignRecipients)
        .set({ eligibility: "excluded", reviewReason: "suppressed", reviewNote: "Suppressed before approval.", updatedAt: new Date() })
        .where(eq(campaignRecipients.id, row.id));
    }
  }
  const ready = await db
    .select()
    .from(campaignRecipients)
    .where(and(eq(campaignRecipients.campaignId, campaignId), eq(campaignRecipients.eligibility, "ready")));
  if (ready.length === 0) throw campaignError("NO_READY", "No ready recipients to approve.");

  // Render every final body in memory first; persist only when all pass.
  const env = getEnv();
  const rendered = ready.map((row) => {
    const name = sanitizeFirstName(row.originalFirstName);
    const body = renderTemplateBody(row.templateKey, name.firstName, { businessName: campaign.brand, bookingUrl: campaign.bookingUrl });
    assertSendableBody(body);
    const segments = estimateSegments(body, { smartEncode: true });
    if (segments.segments > env.MAX_SMS_SEGMENTS_PER_MESSAGE) {
      throw campaignError("BODY_TOO_LONG", `Rendered message for a recipient needs ${segments.segments} segments (max ${env.MAX_SMS_SEGMENTS_PER_MESSAGE}).`);
    }
    return { id: row.id, firstName: name.firstName, body, hash: hashBody(body) };
  });
  for (const item of rendered) {
    await db
      .update(campaignRecipients)
      .set({ renderedFirstName: item.firstName, renderedBody: item.body, renderedBodyHash: item.hash, updatedAt: new Date() })
      .where(eq(campaignRecipients.id, item.id));
  }
  const manifestHash = await computeManifestHash(campaignId);
  const now = new Date();
  const approvedRow = await db
    .update(campaigns)
    .set({
      status: "approved",
      approvedBy: actor.email,
      approvedAt: now,
      // Fresh approval requires fresh compliance confirmation and test send.
      // Presence after this point proves they happened for THIS manifest.
      complianceConfirmedBy: null,
      complianceConfirmedAt: null,
      testSendStatus: null,
      testSendAt: null,
      testSendTo: null,
      testSendSid: null,
      manifestHash,
      manifestFrozenAt: now,
      updatedAt: now,
    })
    .where(and(eq(campaigns.id, campaignId), eq(campaigns.status, "review")))
    .returning({ id: campaigns.id });
  if (!approvedRow[0]) {
    throw campaignError("BAD_TRANSITION", "This campaign is no longer in review and cannot be approved.");
  }
  // Close the render-to-freeze race (for example a re-import during
  // review): if the recipient set changed underfoot, the frozen manifest
  // no longer matches and approval must not stand.
  const verifyHash = await computeManifestHash(campaignId);
  if (verifyHash !== manifestHash) {
    await invalidateApproval(campaignId, actor, "Recipient set changed during approval; manifest mismatch.");
    throw campaignError("MANIFEST_CHANGED", "Recipients changed while approval was running. Review the campaign again before approving.");
  }
  await writeCampaignAudit({ userId: actor.id, action: "campaign.approve", targetId: campaignId, outcome: `approved ready=${ready.length}` });
  logInfo("campaign.approved", { campaignId, ready: ready.length });
  return getCampaignOrThrow(campaignId);
}

export async function confirmCompliance(campaignId: string, actor: { id: string; email: string }, confirmed: boolean) {
  if (!confirmed) throw campaignError("NOT_CONFIRMED", "Compliance confirmation is required.");
  const campaign = await getCampaignOrThrow(campaignId);
  if (campaign.status !== "approved") throw campaignError("BAD_TRANSITION", "Compliance can only be confirmed for approved campaigns.");
  if (!campaign.approvedAt) throw campaignError("NOT_APPROVED", "Campaign is not approved.");
  const db = await getDb();
  const now = new Date();
  const confirmedRow = await db
    .update(campaigns)
    .set({ complianceConfirmedBy: actor.email, complianceConfirmedAt: now, updatedAt: now })
    .where(and(eq(campaigns.id, campaignId), eq(campaigns.status, "approved")))
    .returning({ id: campaigns.id });
  if (!confirmedRow[0]) {
    throw campaignError("BAD_TRANSITION", "Compliance can only be confirmed for approved campaigns.");
  }
  await writeCampaignAudit({ userId: actor.id, action: "campaign.comply", targetId: campaignId, outcome: "compliance confirmed" });
  return getCampaignOrThrow(campaignId);
}

export async function transitionCampaign(
  campaignId: string,
  action: "submit" | "back" | "approve" | "invalidate",
  actor: { id: string; email: string },
) {
  if (action === "submit") return submitForReview(campaignId, actor);
  if (action === "back") return sendBackToDraft(campaignId, actor);
  if (action === "approve") return approveCampaign(campaignId, actor);
  return invalidateApproval(campaignId, actor, "manual send-back to review");
}

export async function listRecipients(input: {
  campaignId: string;
  businessId?: string;
  eligibility?: string;
  cohort?: string;
  sendStatus?: string;
  search?: string;
  page?: number;
  pageSize?: number;
}) {
  const campaign = await getCampaignOrThrow(input.campaignId, input.businessId);
  const db = await getDb();
  const page = Math.max(1, input.page ?? 1);
  const pageSize = Math.min(250, Math.max(1, input.pageSize ?? 100));
  const filters = [eq(campaignRecipients.campaignId, input.campaignId)];
  if (input.eligibility) filters.push(eq(campaignRecipients.eligibility, input.eligibility));
  if (input.cohort) filters.push(eq(campaignRecipients.cohort, input.cohort));
  if (input.sendStatus) filters.push(eq(campaignRecipients.sendStatus, input.sendStatus));
  if (input.search?.trim()) {
    const q = `%${input.search.trim().slice(0, 40)}%`;
    filters.push(
      or(
        ilike(campaignRecipients.originalFirstName, q),
        ilike(campaignRecipients.phoneE164, q),
        ilike(campaignRecipients.sourceCustomerId, q),
      )!,
    );
  }
  const rows = await db
    .select()
    .from(campaignRecipients)
    .where(and(...filters))
    .orderBy(campaignRecipients.createdAt, campaignRecipients.id)
    .limit(pageSize + 1)
    .offset((page - 1) * pageSize);
  const hasMore = rows.length > pageSize;
  // Exact preview: the frozen stored body after approval, otherwise the same
  // renderer approval will use (clearly marked as not yet frozen).
  const items = rows.slice(0, pageSize).map((row) => {
    if (row.renderedBody) {
      const estimate = estimateSegments(row.renderedBody, { smartEncode: true });
      return { ...row, previewBody: row.renderedBody, previewSegments: estimate.segments, previewEncoding: estimate.encoding, previewFrozen: true };
    }
    try {
      const name = sanitizeFirstName(row.originalFirstName);
      const body = renderTemplateBody(row.templateKey, name.firstName, { businessName: campaign.brand, bookingUrl: campaign.bookingUrl });
      const estimate = estimateSegments(body, { smartEncode: true });
      return { ...row, previewBody: body, previewSegments: estimate.segments, previewEncoding: estimate.encoding, previewFrozen: false };
    } catch {
      return { ...row, previewBody: "", previewSegments: 0, previewEncoding: "", previewFrozen: false };
    }
  });
  return { items, page, pageSize, hasMore };
}

export async function latestImport(campaignId: string, businessId?: string) {
  if (businessId) await getCampaignOrThrow(campaignId, businessId);
  const db = await getDb();
  const [row] = await db
    .select()
    .from(campaignImports)
    .where(eq(campaignImports.campaignId, campaignId))
    .orderBy(desc(campaignImports.createdAt))
    .limit(1);
  return row ?? null;
}

export function maskPhone(e164: string) {
  const digits = e164.replace(/\D/g, "");
  return `••• ••• ${digits.slice(-4)}`;
}

export async function testSendCampaign(input: {
  campaignId: string;
  to: string;
  firstName?: string;
  templateKey?: string;
  actor: { id: string; email: string; name: string };
}) {
  const { getSmsProviderAsync } = await import("@/lib/twilio/get-provider");
  const { webhookUrl } = await import("@/lib/twilio/validate");
  const campaign = await getCampaignOrThrow(input.campaignId);
  if (campaign.status !== "approved" && campaign.status !== "paused" && campaign.status !== "sending") {
    throw campaignError("BAD_TRANSITION", "Test sends require an approved campaign.");
  }
  if (isCampaignExpired(campaign)) throw campaignError("EXPIRED", "Campaign offer has expired.");
  const to = normalizeToE164(input.to);
  if (!to) throw campaignError("BAD_PHONE", "Enter a valid test phone number.");
  const fromPhone = await requireSmsPhone(campaign.businessId);
  if (phonesMatch(to, fromPhone.phoneE164)) {
    throw campaignError("BAD_PHONE", "That is this campaign's own sending number, so a test message would loop back to itself. Choose a different test number.");
  }
  const destinationRejectionMessage = destinationRejection(to);
  if (destinationRejectionMessage) throw campaignError("DESTINATION_NOT_ALLOWED", destinationRejectionMessage);
  const templateKey = input.templateKey ?? "recent_clients";
  const name = sanitizeFirstName(input.firstName ?? null);
  const body = renderTemplateBody(templateKey, name.firstName, { businessName: campaign.brand, bookingUrl: campaign.bookingUrl });
  if (await isSuppressed(campaign.businessId, to)) {
    throw campaignError("SUPPRESSED", "That number has opted out. Test sends respect opt-outs.", 409);
  }
  const estimate = estimateSegments(body, { smartEncode: true });
  if (estimate.segments > getEnv().MAX_SMS_SEGMENTS_PER_MESSAGE) {
    throw campaignError("BODY_TOO_LONG", `Test message needs ${estimate.segments} segments (max ${getEnv().MAX_SMS_SEGMENTS_PER_MESSAGE}).`);
  }
  try {
    await assertSendRateLimit(input.actor.id, input.campaignId);
  } catch (error) {
    if (error instanceof RateLimitError) throw campaignError("RATE_LIMIT", error.message, 429);
    throw error;
  }
  const provider = await getSmsProviderAsync();
  const result = await provider.send({
    to,
    from: fromPhone.phoneE164,
    body,
    statusCallback: webhookUrl("/api/twilio/campaign-status"),
    validityPeriod: 600,
    smartEncoded: true,
  });
  const db = await getDb();
  const now = new Date();
  if (result.kind === "accepted") {
    await db
      .update(campaigns)
      .set({ testSendStatus: "sent", testSendAt: now, testSendTo: to, testSendSid: result.sid, updatedAt: now })
      .where(eq(campaigns.id, input.campaignId));
    await writeCampaignAudit({ userId: input.actor.id, action: "campaign.test", targetId: input.campaignId, outcome: "sent" });
    logInfo("campaign.test.sent", { campaignId: input.campaignId });
    return { ok: true as const, sid: result.sid, body, usedFallback: name.usedFallback };
  }
  await db
    .update(campaigns)
    .set({ testSendStatus: result.kind, testSendAt: now, testSendTo: to, updatedAt: now })
    .where(eq(campaigns.id, input.campaignId));
  await writeCampaignAudit({ userId: input.actor.id, action: "campaign.test", targetId: input.campaignId, outcome: result.kind });
  return {
    ok: false as const,
    error: result.kind === "rejected" ? result.errorMessage : "Test send outcome unknown. Check Twilio before retrying.",
  };
}
