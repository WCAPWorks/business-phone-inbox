import { and, eq, sql } from "drizzle-orm";
import { campaignRecipients, campaigns, conversations, messages } from "@/db/schema";
import { requireSmsPhone } from "@/lib/business/access";
import { newId } from "@/lib/crypto";
import { getDb } from "@/lib/db";
import { getEnv, isMockSendAllowed } from "@/lib/env";
import { getRuntimeTelecomConfig } from "@/lib/twilio/runtime-config";
import {
  campaignError,
  computeManifestHash,
  getCampaignOrThrow,
  invalidateApproval,
  isCampaignExpired,
  recipientCounts,
  writeCampaignAudit,
} from "@/lib/campaigns/service";
import { assertSendableBody, hashBody } from "@/lib/campaigns/render";
import { isSuppressed, suppressPhone } from "@/lib/campaigns/suppression";
import { syncContactForConversation } from "@/lib/contacts/service";
import { logInfo, logWarn } from "@/lib/logging";
import { destinationRejection, phonesMatch } from "@/lib/phone";
import { previewText } from "@/lib/time";
import { getSmsProviderAsync } from "@/lib/twilio/get-provider";
import { assertCampaignSendLimit, RateLimitError } from "@/lib/security/rate-limit";
import { isOptOutError, mapTwilioStatus } from "@/lib/twilio/status";
import { webhookUrl } from "@/lib/twilio/validate";

export const CAMPAIGN_VALIDITY_PERIOD_SECONDS = 14400;
export const STALE_CLAIM_MINUTES = 15;
export const CAMPAIGN_BATCH_DEFAULT = 10;
export const CAMPAIGN_BATCH_MAX = 25;
export const TWILIO_PACING_MS = 250;

type RecipientRow = typeof campaignRecipients.$inferSelect;

function rowsOf(raw: unknown): Array<Record<string, unknown>> {
  if (Array.isArray(raw)) return raw as Array<Record<string, unknown>>;
  const rows = (raw as { rows?: Array<Record<string, unknown>> }).rows;
  return Array.isArray(rows) ? rows : [];
}

function toRecipient(row: Record<string, unknown>): RecipientRow {
  return {
    id: String(row.id),
    campaignId: String(row.campaign_id),
    source: String(row.source ?? "csv_import"),
    sourceCustomerId: (row.source_customer_id as string) ?? null,
    originalFirstName: (row.original_first_name as string) ?? null,
    renderedFirstName: (row.rendered_first_name as string) ?? null,
    originalPhone: (row.original_phone as string) ?? null,
    phoneE164: String(row.phone_e164),
    lastVisitAt: row.last_visit_at ? new Date(row.last_visit_at as string) : null,
    cohort: String(row.cohort),
    templateKey: String(row.template_key),
    consentBasis: (row.consent_basis as string) ?? null,
    consentReferenceAt: row.consent_reference_at ? new Date(row.consent_reference_at as string) : null,
    eligibility: String(row.eligibility ?? "review"),
    reviewReason: (row.review_reason as string) ?? null,
    reviewNote: (row.review_note as string) ?? null,
    renderedBody: (row.rendered_body as string) ?? null,
    renderedBodyHash: (row.rendered_body_hash as string) ?? null,
    sendStatus: String(row.send_status ?? "pending"),
    twilioSid: (row.twilio_sid as string) ?? null,
    twilioErrorCode: (row.twilio_error_code as string) ?? null,
    twilioErrorDetail: (row.twilio_error_detail as string) ?? null,
    sendAttemptId: (row.send_attempt_id as string) ?? null,
    claimedAt: row.claimed_at ? new Date(row.claimed_at as string) : null,
    sentAt: row.sent_at ? new Date(row.sent_at as string) : null,
    deliveredAt: row.delivered_at ? new Date(row.delivered_at as string) : null,
    failedAt: row.failed_at ? new Date(row.failed_at as string) : null,
    createdAt: new Date(row.created_at as string),
    updatedAt: new Date(row.updated_at as string),
  };
}

// Skip recipients suppressed after approval. Forward-only: nothing returns to
// a sendable state here.
export async function sweepNewSuppressions(campaignId: string) {
  const db = await getDb();
  const raw = await db.execute(sql`
    UPDATE campaign_recipients r
    SET send_status = 'skipped_suppressed', updated_at = now()
    WHERE r.campaign_id = ${campaignId}
      AND r.send_status = 'pending'
      AND EXISTS (
        SELECT 1 FROM sms_suppressions s
        JOIN campaigns c ON c.id = r.campaign_id
        WHERE s.phone_e164 = r.phone_e164 AND s.suppressed AND s.business_id = c.business_id
      )
    RETURNING r.id
  `);
  return rowsOf(raw).length;
}

// A stale "sending" row means the process may have died around the Twilio
// call. It becomes reconciliation-required, NEVER pending again.
export async function sweepStaleClaims(campaignId: string) {
  const db = await getDb();
  const raw = await db.execute(sql`
    UPDATE campaign_recipients
    SET send_status = 'needs_reconciliation',
        twilio_error_detail = COALESCE(twilio_error_detail, 'Claim went stale: outcome unknown. Do not auto-retry.'),
        updated_at = now()
    WHERE campaign_id = ${campaignId}
      AND send_status = 'sending'
      AND claimed_at < now() - make_interval(mins => ${STALE_CLAIM_MINUTES})
    RETURNING id
  `);
  return rowsOf(raw).length;
}

// Single-statement atomic claim. The database is the authority: concurrent
// operators, browsers, and workers cannot claim the same recipient.
export async function claimNextRecipient(campaignId: string): Promise<RecipientRow | null> {
  const db = await getDb();
  const attemptId = newId();
  const raw = await db.execute(sql`
    WITH next AS (
      SELECT id FROM campaign_recipients
      WHERE campaign_id = ${campaignId}
        AND eligibility = 'ready'
        AND send_status = 'pending'
        AND NOT EXISTS (
          SELECT 1 FROM sms_suppressions s
          JOIN campaigns c ON c.id = ${campaignId}
          WHERE s.phone_e164 = campaign_recipients.phone_e164
            AND s.suppressed
            AND s.business_id = c.business_id
        )
      ORDER BY created_at ASC, id ASC
      LIMIT 1 FOR UPDATE SKIP LOCKED
    )
    UPDATE campaign_recipients r
    SET send_status = 'sending',
        send_attempt_id = ${attemptId},
        claimed_at = now(),
        updated_at = now()
    FROM next WHERE r.id = next.id AND r.send_status = 'pending'
    RETURNING r.*
  `);
  const rows = rowsOf(raw);
  return rows.length > 0 ? toRecipient(rows[0]) : null;
}

async function recordHistory(input: {
  businessId: string;
  phone: string;
  body: string;
  sid: string;
  status: string;
  numSegments?: number;
  actor: { id: string; name: string };
}) {
  // Best-effort mirror into the 1:1 inbox so replies thread correctly. The
  // campaign_recipients row is the send ledger; this must never fail a send.
  try {
    const db = await getDb();
    const now = new Date();
    const inserted = await db
      .insert(conversations)
      .values({
        id: newId(),
        businessId: input.businessId,
        remotePhoneE164: input.phone,
        lastMessagePreview: previewText(input.body),
        lastMessageDirection: "outbound",
        lastMessageAt: now,
        createdAt: now,
        updatedAt: now,
      })
      .onConflictDoNothing()
      .returning({ id: conversations.id });
    let conversationId = inserted[0]?.id ?? null;
    if (!conversationId) {
      const [existing] = await db
        .select({ id: conversations.id })
        .from(conversations)
        .where(and(eq(conversations.businessId, input.businessId), eq(conversations.remotePhoneE164, input.phone)))
        .limit(1);
      conversationId = existing?.id ?? null;
    }
    if (!conversationId) return;
    await syncContactForConversation({ businessId: input.businessId, phoneE164: input.phone });
    await db
      .insert(messages)
      .values({
        id: newId(),
        businessId: input.businessId,
        conversationId,
        direction: "outbound",
        body: input.body,
        twilioSid: input.sid,
        providerStatus: input.status || "queued",
        numSegments: input.numSegments ?? null,
        sentByUserId: input.actor.id,
        sentByName: input.actor.name,
        numMedia: 0,
        createdAt: now,
        providerCreatedAt: now,
        sentAt: mapTwilioStatus(input.status) === "sent" || mapTwilioStatus(input.status) === "delivered" ? now : null,
      })
      .onConflictDoNothing();
    await db
      .update(conversations)
      .set({
        lastMessageAt: now,
        lastMessagePreview: previewText(input.body),
        lastMessageDirection: "outbound",
        updatedAt: now,
      })
      .where(eq(conversations.id, conversationId));
  } catch {
    logWarn("campaign.history_mirror_failed", {});
  }
}

export async function sendOneRecipient(input: {
  campaignId: string;
  recipient: RecipientRow;
  actor: { id: string; name: string; email: string };
}): Promise<"sent" | "failed" | "skipped_suppressed" | "needs_reconciliation"> {
  // Deliberately outside the 1:1 per-minute windows: campaign volume is
  // operator-confirmed and paced per batch. The rolling-24h total is still
  // a persistent DB reservation (see assertCampaignSendLimit), so restarts
  // and concurrent workers cannot exceed the daily cap.
  const db = await getDb();
  const row = input.recipient;
  if (!row.renderedBody || !row.renderedBodyHash || hashBody(row.renderedBody) !== row.renderedBodyHash) {
    throw campaignError("BODY_MISMATCH", "Frozen message body missing or altered. Approval is invalid.");
  }
  assertSendableBody(row.renderedBody);
  const campaign = await getCampaignOrThrow(input.campaignId);
  const fromPhone = await requireSmsPhone(campaign.businessId);
  if (phonesMatch(row.phoneE164, fromPhone.phoneE164)) {
    await db
      .update(campaignRecipients)
      .set({ sendStatus: "failed", twilioErrorCode: "SELF_NUMBER", twilioErrorDetail: "Recipient matches the sending number.", failedAt: new Date(), updatedAt: new Date() })
      .where(eq(campaignRecipients.id, row.id));
    return "failed";
  }
  const destError = destinationRejection(row.phoneE164);
  if (destError) {
    await db
      .update(campaignRecipients)
      .set({ sendStatus: "failed", twilioErrorCode: "DESTINATION_NOT_ALLOWED", twilioErrorDetail: destError.slice(0, 500), failedAt: new Date(), updatedAt: new Date() })
      .where(eq(campaignRecipients.id, row.id));
    return "failed";
  }
  if (await isSuppressed(campaign.businessId, row.phoneE164)) {
    await db
      .update(campaignRecipients)
      .set({ sendStatus: "skipped_suppressed", twilioErrorDetail: "Suppressed before provider call.", updatedAt: new Date() })
      .where(eq(campaignRecipients.id, row.id));
    return "skipped_suppressed";
  }
  try {
    await assertCampaignSendLimit(input.actor.id, input.campaignId);
  } catch (error) {
    if (error instanceof RateLimitError) {
      throw campaignError("DAILY_LIMIT", error.message, 429);
    }
    throw error;
  }
  const provider = await getSmsProviderAsync();
  const serviceSid = (await getRuntimeTelecomConfig()).messagingServiceSid || undefined;
  const result = await provider.send({
    to: row.phoneE164,
    from: fromPhone.phoneE164,
    messagingServiceSid: serviceSid,
    body: row.renderedBody,
    statusCallback: webhookUrl("/api/twilio/campaign-status"),
    validityPeriod: CAMPAIGN_VALIDITY_PERIOD_SECONDS,
    smartEncoded: true,
  });
  const now = new Date();
  if (result.kind === "accepted") {
    await db
      .update(campaignRecipients)
      .set({ sendStatus: "sent", twilioSid: result.sid, sentAt: result.dateCreated ?? now, updatedAt: now })
      .where(eq(campaignRecipients.id, row.id));
    await recordHistory({
      businessId: campaign.businessId,
      phone: row.phoneE164,
      body: row.renderedBody,
      sid: result.sid,
      status: result.status,
      numSegments: result.numSegments,
      actor: input.actor,
    });
    return "sent";
  }
  if (result.kind === "rejected") {
    await db
      .update(campaignRecipients)
      .set({
        sendStatus: "failed",
        twilioErrorCode: result.errorCode ?? null,
        twilioErrorDetail: result.errorMessage.slice(0, 500),
        failedAt: now,
        updatedAt: now,
      })
      .where(eq(campaignRecipients.id, row.id));
    if (isOptOutError(result.errorCode)) {
      await suppressPhone({
        businessId: campaign.businessId,
        phone: row.phoneE164,
        reason: "Twilio 21610 unsubscribed-recipient rejection",
        source: "twilio_error_21610",
      });
    }
    return "failed";
  }
  await db
    .update(campaignRecipients)
    .set({ sendStatus: "needs_reconciliation", twilioErrorDetail: result.errorMessage.slice(0, 500), updatedAt: now })
    .where(eq(campaignRecipients.id, row.id));
  logWarn("campaign.send.ambiguous", { campaignId: input.campaignId });
  return "needs_reconciliation";
}

export type LiveGate = { ok: boolean; code: string; detail: string };

export async function checkLiveGates(campaignId: string, businessId?: string): Promise<LiveGate[]> {
  const campaign = await getCampaignOrThrow(campaignId, businessId);
  const env = getEnv();
  const counts = await recipientCounts(campaignId, businessId);
  const gates: LiveGate[] = [];
  const push = (ok: boolean, code: string, detail: string) => gates.push({ ok, code, detail });
  push(campaign.status === "approved" || campaign.status === "sending" || campaign.status === "paused", "STATUS", "Campaign must be approved.");
  push(Boolean(campaign.approvedAt), "APPROVED", "Campaign must be approved.");
  push(Boolean(campaign.manifestHash), "MANIFEST", "Recipient manifest must be frozen.");
  push(
    Boolean(
      campaign.complianceConfirmedAt &&
      campaign.approvedAt &&
      campaign.complianceConfirmedAt.getTime() >= campaign.approvedAt.getTime(),
    ),
    "COMPLIANCE",
    "Compliance confirmation must be completed after approval.",
  );
  push(
    campaign.testSendStatus === "sent" &&
    Boolean(
      campaign.testSendAt &&
      campaign.approvedAt &&
      campaign.testSendAt.getTime() >= campaign.approvedAt.getTime(),
    ),
    "TEST_SEND",
    "At least one successful test send must occur after approval.",
  );
  push(!isCampaignExpired(campaign), "EXPIRY", "Offer must not be expired.");
  const runtimeConfig = await getRuntimeTelecomConfig();
  push(runtimeConfig.liveSendEnabled || isMockSendAllowed(env), "LIVE_SEND", "Live texting must be turned on in Phone connection (or mock mode in dev/test).");
  push(runtimeConfig.allowLiveSmsCampaigns, "CAMPAIGN_FLAG", "Live SMS campaigns must be enabled before sending a batch.");
  push(counts.review === 0 || true, "REVIEW_INFO", `${counts.review} recipients in manual review (never selected to send).`);
  return gates;
}

export function gateBlockers(gates: LiveGate[]) {
  return gates.filter((g) => !g.ok && g.code !== "REVIEW_INFO");
}

export async function pendingSendCount(campaignId: string, businessId?: string) {
  if (businessId) await getCampaignOrThrow(campaignId, businessId);
  const db = await getDb();
  const raw = await db.execute(sql`
    SELECT COUNT(*)::int AS n FROM campaign_recipients
    JOIN campaigns c ON c.id = campaign_recipients.campaign_id
    WHERE campaign_recipients.campaign_id = ${campaignId}
      AND campaign_recipients.eligibility = 'ready'
      AND campaign_recipients.send_status = 'pending'
      AND NOT EXISTS (
        SELECT 1 FROM sms_suppressions s
        WHERE s.phone_e164 = campaign_recipients.phone_e164
          AND s.suppressed
          AND s.business_id = c.business_id
      )
  `);
  const rows = rowsOf(raw);
  return Number(rows[0]?.n ?? 0);
}

export async function startSending(input: {
  campaignId: string;
  confirmation: string;
  actor: { id: string; name: string; email: string };
  batchSize?: number;
}) {
  const campaign = await getCampaignOrThrow(input.campaignId);
  if (campaign.status !== "approved") throw campaignError("BAD_TRANSITION", "Only approved campaigns can start sending.");
  const gates = await checkLiveGates(input.campaignId);
  const blockers = gateBlockers(gates);
  if (blockers.length > 0) {
    throw campaignError(blockers[0].code, `Live send blocked: ${blockers[0].detail}`, 403);
  }
  // Exclude post-approval opt-outs, then prove the frozen manifest still
  // matches. Any drift invalidates approval instead of sending.
  const preSwept = await sweepNewSuppressions(input.campaignId);
  const manifest = await computeManifestHash(input.campaignId);
  if (manifest !== campaign.manifestHash) {
    await invalidateApproval(input.campaignId, input.actor, "manifest drift at send start");
    throw campaignError("MANIFEST_DRIFT", "Recipient set changed after approval. Review and approve again.");
  }
  const pending = await pendingSendCount(input.campaignId);
  if (pending === 0) throw campaignError("NOTHING_TO_SEND", "No pending recipients to send.");
  if (input.confirmation.trim() !== `SEND ${pending}`) {
    throw campaignError("BAD_CONFIRMATION", `Type SEND ${pending} to confirm.`);
  }
  const db = await getDb();
  // Atomic guard: only one starter wins; concurrent starts see no row.
  const raw = await db.execute(sql`
    UPDATE campaigns
    SET status = 'sending', sending_started_at = COALESCE(sending_started_at, now()), updated_at = now()
    WHERE id = ${input.campaignId} AND status = 'approved'
    RETURNING id
  `);
  if (rowsOf(raw).length === 0) {
    throw campaignError("ALREADY_STARTED", "Campaign is no longer approved. Another operator may have started it.");
  }
  await writeCampaignAudit({ userId: input.actor.id, action: "campaign.start", targetId: input.campaignId, outcome: `started pending=${pending}` });
  logInfo("campaign.started", { campaignId: input.campaignId, pending });
  const batch = await processBatch({ campaignId: input.campaignId, actor: input.actor, batchSize: input.batchSize });
  batch.skipped += preSwept;
  return batch;
}

export type BatchResult = {
  done: boolean;
  reason: string | null;
  sent: number;
  failed: number;
  skipped: number;
  needsReconciliation: number;
  counts: Awaited<ReturnType<typeof recipientCounts>>;
  status: string;
};

export async function processBatch(input: {
  campaignId: string;
  actor: { id: string; name: string; email: string };
  batchSize?: number;
}): Promise<BatchResult> {
  const size = Math.min(CAMPAIGN_BATCH_MAX, Math.max(1, input.batchSize ?? CAMPAIGN_BATCH_DEFAULT));
  let campaign = await getCampaignOrThrow(input.campaignId);
  if (campaign.status !== "sending") {
    return {
      done: campaign.status === "completed",
      reason: `Campaign is ${campaign.status}.`,
      sent: 0,
      failed: 0,
      skipped: 0,
      needsReconciliation: 0,
      counts: await recipientCounts(input.campaignId),
      status: campaign.status,
    };
  }
  if (isCampaignExpired(campaign)) {
    const db = await getDb();
    await db.update(campaigns).set({ status: "paused", updatedAt: new Date() }).where(eq(campaigns.id, input.campaignId));
    await writeCampaignAudit({ userId: input.actor.id, action: "campaign.pause", targetId: input.campaignId, outcome: "auto-paused: expired" });
    return {
      done: false,
      reason: "Offer expired. Campaign auto-paused.",
      sent: 0,
      failed: 0,
      skipped: 0,
      needsReconciliation: 0,
      counts: await recipientCounts(input.campaignId),
      status: "paused",
    };
  }
  const env = getEnv();
  const runtimeCheck = async () => {
    const cfg = await getRuntimeTelecomConfig();
    return cfg.allowLiveSmsCampaigns && (cfg.liveSendEnabled || isMockSendAllowed(env));
  };
  if (!(await runtimeCheck())) {
    const db = await getDb();
    await db.update(campaigns).set({ status: "paused", updatedAt: new Date() }).where(eq(campaigns.id, input.campaignId));
    await writeCampaignAudit({ userId: input.actor.id, action: "campaign.pause", targetId: input.campaignId, outcome: "auto-paused: live campaigns disabled" });
    return {
      done: false,
      reason: "Live SMS campaigns were turned off. Campaign paused.",
      sent: 0,
      failed: 0,
      skipped: 0,
      needsReconciliation: 0,
      counts: await recipientCounts(input.campaignId),
      status: "paused",
    };
  }
  const swept = await sweepNewSuppressions(input.campaignId);
  const stale = await sweepStaleClaims(input.campaignId);
  if (stale > 0) logWarn("campaign.stale_claims", { campaignId: input.campaignId, stale });
  const provider = await getSmsProviderAsync();
  const result: BatchResult = {
    done: false,
    reason: null,
    sent: 0,
    failed: 0,
    skipped: swept,
    needsReconciliation: 0,
    counts: await recipientCounts(input.campaignId),
    status: "sending",
  };
  for (let i = 0; i < size; i += 1) {
    campaign = await getCampaignOrThrow(input.campaignId);
    if (campaign.status !== "sending") {
      result.reason = `Campaign is ${campaign.status}.`;
      result.status = campaign.status;
      break;
    }
    if (!(await runtimeCheck())) {
      const db = await getDb();
      await db.update(campaigns).set({ status: "paused", updatedAt: new Date() }).where(eq(campaigns.id, input.campaignId));
      await writeCampaignAudit({ userId: input.actor.id, action: "campaign.pause", targetId: input.campaignId, outcome: "auto-paused: live campaigns disabled" });
      result.reason = "Live SMS campaigns were turned off. Campaign paused.";
      result.status = "paused";
      break;
    }
    const next = await claimNextRecipient(input.campaignId);
    if (!next) break;
    let outcome: Awaited<ReturnType<typeof sendOneRecipient>>;
    try {
      outcome = await sendOneRecipient({ campaignId: input.campaignId, recipient: next, actor: input.actor });
    } catch (error) {
      if ((error as { code?: string }).code !== "DAILY_LIMIT") throw error;
      // Hard daily cap: hand the claim back untouched and pause. Nothing
      // was sent to this recipient, so returning it to pending is safe.
      const db = await getDb();
      await db
        .update(campaignRecipients)
        .set({ sendStatus: "pending", claimedAt: null, sendAttemptId: null, updatedAt: new Date() })
        .where(and(eq(campaignRecipients.id, next.id), eq(campaignRecipients.sendStatus, "sending")));
      await db
        .update(campaigns)
        .set({ status: "paused", updatedAt: new Date() })
        .where(eq(campaigns.id, input.campaignId));
      await writeCampaignAudit({
        userId: input.actor.id,
        action: "campaign.pause",
        targetId: input.campaignId,
        outcome: "auto-paused: daily campaign send limit reached",
      });
      result.reason = "Daily campaign send limit reached. Campaign paused; remaining recipients were not sent.";
      result.status = "paused";
      break;
    }
    if (outcome === "sent") result.sent += 1;
    else if (outcome === "failed") result.failed += 1;
    else if (outcome === "skipped_suppressed") result.skipped += 1;
    else result.needsReconciliation += 1;
    if (provider.id === "twilio" && i + 1 < size) {
      await new Promise((resolve) => setTimeout(resolve, TWILIO_PACING_MS));
    }
  }
  const counts = await recipientCounts(input.campaignId);
  result.counts = counts;
  if (counts.pending === 0 && counts.sending === 0 && counts.needsReconciliation === 0) {
    const db = await getDb();
    const completed = await db
      .update(campaigns)
      .set({ status: "completed", completedAt: new Date(), updatedAt: new Date() })
      .where(and(eq(campaigns.id, input.campaignId), eq(campaigns.status, "sending")))
      .returning({ id: campaigns.id });
    if (completed[0]) {
      await writeCampaignAudit({
        userId: input.actor.id,
        action: "campaign.complete",
        targetId: input.campaignId,
        outcome: `sent=${counts.sent} delivered=${counts.delivered} failed=${counts.failed} skipped=${counts.skippedSuppressed}`,
      });
      result.done = true;
      result.status = "completed";
      logInfo("campaign.completed", { campaignId: input.campaignId });
    }
  } else if (counts.pending === 0 && counts.sending === 0) {
    result.reason = "reconciliation_required";
  }
  await writeCampaignAudit({
    userId: input.actor.id,
    action: "campaign.batch",
    targetId: input.campaignId,
    outcome: `sent=${result.sent} failed=${result.failed} skipped=${result.skipped} recon=${result.needsReconciliation}`,
  });
  return result;
}

export async function pauseCampaign(campaignId: string, actor: { id: string; email: string }) {
  const campaign = await getCampaignOrThrow(campaignId);
  if (campaign.status !== "sending") throw campaignError("BAD_TRANSITION", "Only a sending campaign can be paused.");
  const db = await getDb();
  const paused = await db.update(campaigns).set({ status: "paused", updatedAt: new Date() })
    .where(and(eq(campaigns.id, campaignId), eq(campaigns.status, "sending"))).returning({ id: campaigns.id });
  if (!paused[0]) throw campaignError("BAD_TRANSITION", "Only a sending campaign can be paused.");
  await writeCampaignAudit({ userId: actor.id, action: "campaign.pause", targetId: campaignId, outcome: "paused" });
  return getCampaignOrThrow(campaignId);
}

export async function resumeCampaign(input: {
  campaignId: string;
  actor: { id: string; name: string; email: string };
  batchSize?: number;
}) {
  const campaign = await getCampaignOrThrow(input.campaignId);
  if (campaign.status !== "paused") throw campaignError("BAD_TRANSITION", "Only a paused campaign can resume.");
  const gates = await checkLiveGates(input.campaignId);
  const blockers = gateBlockers(gates);
  if (blockers.length > 0) {
    throw campaignError(blockers[0].code, `Live send blocked: ${blockers[0].detail}`, 403);
  }
  await sweepNewSuppressions(input.campaignId);
  const manifest = await computeManifestHash(input.campaignId);
  if (manifest !== campaign.manifestHash) {
    throw campaignError("MANIFEST_DRIFT", "Recipient set changed after approval. Review and approve again.");
  }
  const db = await getDb();
  const resumed = await db.update(campaigns).set({ status: "sending", updatedAt: new Date() })
    .where(and(eq(campaigns.id, input.campaignId), eq(campaigns.status, "paused"))).returning({ id: campaigns.id });
  if (!resumed[0]) throw campaignError("BAD_TRANSITION", "Only a paused campaign can resume.");
  await writeCampaignAudit({ userId: input.actor.id, action: "campaign.resume", targetId: input.campaignId, outcome: "resumed" });
  return processBatch({ campaignId: input.campaignId, actor: input.actor, batchSize: input.batchSize });
}

export async function cancelCampaign(campaignId: string, actor: { id: string; email: string }) {
  const campaign = await getCampaignOrThrow(campaignId);
  if (!["draft", "review", "approved", "sending", "paused"].includes(campaign.status)) {
    throw campaignError("BAD_TRANSITION", `Cannot cancel a ${campaign.status} campaign.`);
  }
  const db = await getDb();
  // Claim the transition atomically first: if approval or sending won
  // the race, this cancel fails instead of overwriting their state.
  const claimedCancel = await db.update(campaigns)
    .set({ status: "cancelled", updatedAt: new Date() })
    .where(and(eq(campaigns.id, campaignId), sql`${campaigns.status} IN ('draft', 'review', 'approved', 'sending', 'paused')`))
    .returning({ id: campaigns.id });
  if (!claimedCancel[0]) {
    const now = await getCampaignOrThrow(campaignId);
    throw campaignError("BAD_TRANSITION", `Cannot cancel a ${now.status} campaign.`);
  }
  // Unsent recipients are cancelled. In-flight claims are ambiguous by
  // definition, so they move to reconciliation, never back to pending.
  await db.execute(sql`
    UPDATE campaign_recipients
    SET send_status = CASE WHEN send_status = 'sending' THEN 'needs_reconciliation' ELSE 'cancelled' END,
        updated_at = now()
    WHERE campaign_id = ${campaignId} AND send_status IN ('pending', 'sending')
  `);
  await writeCampaignAudit({ userId: actor.id, action: "campaign.cancel", targetId: campaignId, outcome: "cancelled" });
  return getCampaignOrThrow(campaignId);
}

export async function failCampaign(campaignId: string, actor: { id: string; email: string }) {
  const campaign = await getCampaignOrThrow(campaignId);
  if (campaign.status !== "sending" && campaign.status !== "paused") {
    throw campaignError("BAD_TRANSITION", "Only a sending or paused campaign can be marked failed.");
  }
  const db = await getDb();
  const failedRow = await db.update(campaigns).set({ status: "failed", updatedAt: new Date() })
    .where(and(eq(campaigns.id, campaignId), sql`${campaigns.status} IN ('sending', 'paused')`)).returning({ id: campaigns.id });
  if (!failedRow[0]) throw campaignError("BAD_TRANSITION", "Only a sending or paused campaign can be marked failed.");
  await writeCampaignAudit({ userId: actor.id, action: "campaign.fail", targetId: campaignId, outcome: "marked failed" });
  return getCampaignOrThrow(campaignId);
}

// Manual per-recipient reconciliation. Resolves only on positive Twilio
// evidence; otherwise the row stays put for a human decision.
export async function reconcileRecipient(input: { campaignId: string; recipientId: string; actor: { id: string; email: string } }) {
  const db = await getDb();
  const [row] = await db
    .select()
    .from(campaignRecipients)
    .where(and(eq(campaignRecipients.id, input.recipientId), eq(campaignRecipients.campaignId, input.campaignId)))
    .limit(1);
  if (!row) throw campaignError("NOT_FOUND", "Recipient not found.", 404);
  if (row.sendStatus !== "needs_reconciliation") return { resolved: false as const, reason: `Recipient is ${row.sendStatus}.` };
  const provider = await getSmsProviderAsync();
  if (row.twilioSid) {
    const message = await provider.fetchMessage(row.twilioSid);
    if (!message) return { resolved: false as const, reason: "Twilio has no record of this SID yet." };
    await applyProviderEvidence(row.id, message.status, message.errorCode);
    return { resolved: true as const, reason: `Resolved from Twilio status ${message.status}.` };
  }
  const claimed = row.claimedAt ?? row.updatedAt;
  const since = new Date(claimed.getTime() - 5 * 60_000);
  const until = new Date(Math.min(Date.now(), claimed.getTime() + 60 * 60_000));
  const campaign = await getCampaignOrThrow(input.campaignId);
  const fromPhone = await requireSmsPhone(campaign.businessId);
  const found = await provider.findRecentMessages({
    to: row.phoneE164,
    from: fromPhone.phoneE164,
    since,
    until,
  });
  const matches = found.filter((item) => item.body != null && hashBody(item.body) === row.renderedBodyHash);
  if (matches.length !== 1) {
    logInfo("campaign.reconcile.ambiguous", { campaignId: input.campaignId, count: matches.length });
    return { resolved: false as const, reason: `Found ${matches.length} matching Twilio messages; leaving for human review.` };
  }
  await db
    .update(campaignRecipients)
    .set({ twilioSid: matches[0].sid, updatedAt: new Date() })
    .where(eq(campaignRecipients.id, row.id));
  await applyProviderEvidence(row.id, matches[0].status, matches[0].errorCode);
  await writeCampaignAudit({ userId: input.actor.id, action: "campaign.reconcile", targetId: input.campaignId, outcome: `reconciled ${row.id}` });
  return { resolved: true as const, reason: "Matched exactly one Twilio message." };
}

async function applyProviderEvidence(recipientId: string, status: string, errorCode: string | null) {
  const db = await getDb();
  const delivery = mapTwilioStatus(status);
  const now = new Date();
  const sendStatus = delivery === "delivered" ? "delivered" : delivery === "failed" ? "failed" : "sent";
  await db
    .update(campaignRecipients)
    .set({
      sendStatus,
      twilioErrorCode: errorCode,
      sentAt: sql`COALESCE(${campaignRecipients.sentAt}, ${now})`,
      deliveredAt: sendStatus === "delivered" ? now : null,
      failedAt: sendStatus === "failed" ? now : null,
      updatedAt: now,
    })
    .where(eq(campaignRecipients.id, recipientId));
}

// Explicit human decision to never send this recipient. Forward-only: the row
// can never return to pending.
export async function resolveRecipient(input: { campaignId: string; recipientId: string; actor: { id: string; email: string } }) {
  const db = await getDb();
  const [row] = await db
    .select()
    .from(campaignRecipients)
    .where(and(eq(campaignRecipients.id, input.recipientId), eq(campaignRecipients.campaignId, input.campaignId)))
    .limit(1);
  if (!row) throw campaignError("NOT_FOUND", "Recipient not found.", 404);
  if (row.sendStatus !== "needs_reconciliation") {
    throw campaignError("BAD_STATE", `Only reconciliation-required recipients can be resolved (is ${row.sendStatus}).`);
  }
  await db
    .update(campaignRecipients)
    .set({ sendStatus: "cancelled", twilioErrorDetail: "Manually resolved: operator chose not to send.", updatedAt: new Date() })
    .where(eq(campaignRecipients.id, row.id));
  await writeCampaignAudit({ userId: input.actor.id, action: "campaign.resolve", targetId: input.campaignId, outcome: `resolved ${row.id}` });
  return { ok: true as const };
}
