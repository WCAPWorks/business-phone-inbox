import { and, asc, count, eq, lte, sql } from "drizzle-orm";
import { businessMemberships, businesses, messages, scheduledMessages, workerHeartbeats } from "@/db/schema";
import { BusinessError } from "@/lib/business/access";
import { roleHasPermission } from "@/lib/business/permissions";
import { getDb } from "@/lib/db";
import { getEnv } from "@/lib/env";
import { newId, secretsEqual, sha256Hex } from "@/lib/crypto";
import { logInfo, logWarn } from "@/lib/logging";
import { destinationRejection } from "@/lib/phone";
import { getRuntimeTelecomConfig } from "@/lib/twilio/runtime-config";
import { sendOutboundSms } from "@/lib/messages/send";
import { getConversation } from "@/lib/messages/queries";
import { estimateSegments } from "@/lib/twilio/segmentation";
import { loadSendAttachments } from "@/lib/media/server";

function httpError(status: number, code: string, message: string) {
  return new BusinessError(status, code, message);
}

export function isValidCronSecret(presented: string | null | undefined): boolean {
  const secret = getEnv().CRON_SECRET;
  if (!secret || !presented) return false;
  return secretsEqual(sha256Hex(presented), sha256Hex(secret));
}

export const MAX_PENDING_SCHEDULED_PER_BUSINESS = 250;
export const MAX_PENDING_SCHEDULED_PER_CONVERSATION = 50;
export const MAX_SCHEDULE_HORIZON_MS = 90 * 24 * 60 * 60 * 1000;

export async function createScheduledMessage(input: {
  user: { id: string; email: string; name: string };
  businessId: string;
  businessSlug: string;
  conversationId: string;
  body: string;
  scheduledFor: Date;
  attachmentIds?: string[];
}) {
  const body = input.body.replace(/\r\n/g, "\n").trim();
  const attachmentIds = input.attachmentIds ?? [];
  if (!body && !attachmentIds.length) throw httpError(400, "EMPTY_BODY", "Message cannot be empty.");
  if (!Number.isFinite(input.scheduledFor.getTime())) throw httpError(400, "BAD_TIME", "Choose a valid send time.");
  if (input.scheduledFor.getTime() <= Date.now() + 30_000) {
    throw httpError(400, "TIME_IN_PAST", "Choose a send time at least a few seconds in the future.");
  }
  if (input.scheduledFor.getTime() > Date.now() + MAX_SCHEDULE_HORIZON_MS) {
    throw httpError(400, "TIME_TOO_FAR", "Choose a send time within the next 90 days.");
  }
  const env = getEnv();
  const estimate = estimateSegments(body, { smartEncode: true });
  if (estimate.segments > env.MAX_SMS_SEGMENTS_PER_MESSAGE) {
    throw httpError(400, "TOO_MANY_SEGMENTS", `This message would send ${estimate.segments} SMS segments. Shorten it first.`);
  }
  const db = await getDb();
  const conversation = await getConversation(input.businessId, input.conversationId);
  if (!conversation) throw httpError(404, "NOT_FOUND", "Conversation not found.");
  const destinationError = destinationRejection(conversation.remotePhoneE164);
  if (destinationError) throw httpError(400, "DESTINATION_NOT_ALLOWED", destinationError);
  // Attachments are validated at schedule time (owned by the creator in
  // this conversation), not first at send time where a bad reference
  // would strand the row.
  await loadSendAttachments(attachmentIds, input.conversationId, input.user.id);
  const config = await getRuntimeTelecomConfig();
  const now = new Date();
  const row = await db.transaction(async (tx) => {
    // Serialize workspace-wide pending counts across concurrent conversations
    // so distinct threads cannot collectively exceed MAX_PENDING_SCHEDULED_PER_BUSINESS.
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${`scheduled:${input.businessId}`}))`);
    const lockedConvRaw = await tx.execute(sql`
      SELECT id, opted_out_at
      FROM conversations
      WHERE id = ${conversation.id}::uuid AND business_id = ${input.businessId}::uuid
      FOR UPDATE
    `);
    const lockedRows = (Array.isArray(lockedConvRaw) ? lockedConvRaw : (lockedConvRaw as unknown as { rows: Array<{ id: string; opted_out_at: string | Date | null }> }).rows) as Array<{ id: string; opted_out_at: string | Date | null }>;
    const lockedConv = lockedRows[0];
    if (!lockedConv) throw httpError(404, "NOT_FOUND", "Conversation not found.");
    if (lockedConv.opted_out_at) throw httpError(409, "OPTED_OUT", "This number has opted out of SMS.");
    const [[bizPending], [convPending]] = await Promise.all([
      tx.select({ total: count() }).from(scheduledMessages)
        .where(and(eq(scheduledMessages.businessId, input.businessId), eq(scheduledMessages.status, "pending"))),
      tx.select({ total: count() }).from(scheduledMessages)
        .where(and(
          eq(scheduledMessages.businessId, input.businessId),
          eq(scheduledMessages.conversationId, conversation.id),
          eq(scheduledMessages.status, "pending"),
        )),
    ]);
    if ((convPending?.total ?? 0) >= MAX_PENDING_SCHEDULED_PER_CONVERSATION) {
      throw httpError(429, "SCHEDULE_LIMIT_REACHED", "This conversation already has too many pending scheduled messages.");
    }
    if ((bizPending?.total ?? 0) >= MAX_PENDING_SCHEDULED_PER_BUSINESS) {
      throw httpError(429, "SCHEDULE_LIMIT_REACHED", "This workspace already has too many pending scheduled messages.");
    }
    const inserted = await tx.insert(scheduledMessages).values({
      id: newId(),
      businessId: input.businessId,
      conversationId: conversation.id,
      createdByUserId: input.user.id,
      createdByName: input.user.name,
      body,
      attachmentIds: attachmentIds.length ? attachmentIds : null,
      scheduledFor: input.scheduledFor,
      status: "pending",
      clientRequestId: newId(),
      attempts: 0,
      accountSid: config.accountSid,
      createdAt: now,
      updatedAt: now,
    }).returning();
    return inserted[0];
  });
  if (!row) throw httpError(500, "SCHEDULE_FAILED", "Could not schedule this message.");
  return row;
}

export async function updateScheduledMessage(input: {
  businessId: string;
  id: string;
  body: string;
  scheduledFor: Date;
  editorUserId?: string;
}) {
  const body = input.body.replace(/\r\n/g, "\n").trim();
  if (!Number.isFinite(input.scheduledFor.getTime())) throw httpError(400, "BAD_TIME", "Choose a valid send time.");
  if (input.scheduledFor.getTime() <= Date.now() + 30_000) {
    throw httpError(400, "TIME_IN_PAST", "Choose a send time at least a few seconds in the future.");
  }
  if (input.scheduledFor.getTime() > Date.now() + MAX_SCHEDULE_HORIZON_MS) {
    throw httpError(400, "TIME_TOO_FAR", "Choose a send time within the next 90 days.");
  }
  const db = await getDb();
  const [existing] = await db.select().from(scheduledMessages)
    .where(and(eq(scheduledMessages.id, input.id), eq(scheduledMessages.businessId, input.businessId))).limit(1);
  if (!existing) throw httpError(404, "NOT_FOUND", "Scheduled message not found.");
  if (existing.status !== "pending") {
    throw httpError(409, "NOT_EDITABLE", `This message is ${existing.status} and can no longer be edited.`);
  }
  const hasAttachments = Array.isArray(existing.attachmentIds) && existing.attachmentIds.length > 0;
  if (!body && !hasAttachments) throw httpError(400, "EMPTY_BODY", "Message cannot be empty.");
  if (body) {
    const env = getEnv();
    const estimate = estimateSegments(body, { smartEncode: true });
    if (estimate.segments > env.MAX_SMS_SEGMENTS_PER_MESSAGE) {
      throw httpError(400, "TOO_MANY_SEGMENTS", "That message is too long to schedule.");
    }
  }
  const now = new Date();
  const updated = await db.update(scheduledMessages)
    .set({ body, scheduledFor: input.scheduledFor, updatedByUserId: input.editorUserId ?? existing.updatedByUserId, updatedAt: now })
    .where(and(
      eq(scheduledMessages.id, input.id),
      eq(scheduledMessages.businessId, input.businessId),
      eq(scheduledMessages.status, "pending"),
    ))
    .returning();
  const row = updated[0];
  if (!row) throw httpError(409, "NOT_EDITABLE", "This message can no longer be edited.");
  return row;
}

export async function cancelScheduledMessage(input: { businessId: string; id: string; userId: string }) {
  const db = await getDb();
  const now = new Date();
  const updated = await db.update(scheduledMessages)
    .set({ status: "cancelled", cancelledAt: now, cancelledByUserId: input.userId, updatedAt: now })
    .where(and(
      eq(scheduledMessages.id, input.id),
      eq(scheduledMessages.businessId, input.businessId),
      eq(scheduledMessages.status, "pending"),
    ))
    .returning({ id: scheduledMessages.id });
  if (!updated[0]) {
    const [existing] = await db.select({ status: scheduledMessages.status }).from(scheduledMessages)
      .where(and(eq(scheduledMessages.id, input.id), eq(scheduledMessages.businessId, input.businessId)))
      .limit(1);
    if (!existing) throw httpError(404, "NOT_FOUND", "Scheduled message not found.");
    throw httpError(409, "NOT_CANCELLABLE", `This message is ${existing.status} and can no longer be cancelled.`);
  }
  return { ok: true as const };
}

export async function listScheduledMessages(businessId: string, conversationId?: string) {
  const db = await getDb();
  const filters = [eq(scheduledMessages.businessId, businessId)];
  if (conversationId) filters.push(eq(scheduledMessages.conversationId, conversationId));
  const rows = await db.select().from(scheduledMessages).where(and(...filters))
    .orderBy(asc(scheduledMessages.scheduledFor))
    .limit(200);
  return rows.map((row) => ({
    id: row.id,
    conversationId: row.conversationId,
    body: row.body,
    scheduledFor: row.scheduledFor.toISOString(),
    status: row.status,
    attempts: row.attempts,
    lastError: row.lastError,
    sentAt: row.sentAt?.toISOString() ?? null,
    createdByName: row.createdByName,
    updatedByUserId: row.updatedByUserId ?? null,
    createdAt: row.createdAt.toISOString(),
  }));
}

/**
 * Process due scheduled messages. Each candidate is claimed with a
 * conditional status flip (pending -> processing), so concurrent workers
 * cannot double-send. Sending reuses sendOutboundSms, which re-checks
 * opt-out, suppression-side provider state, segment limits, rate limits,
 * and the live-send kill switch at send time, and is idempotent on the
 * scheduled row's clientRequestId. Ambiguous provider outcomes are marked
 * failed and never auto-retried.
 */
/**
 * Atomically claim one due message for processing. The claim rechecks
 * that the row is still pending AND still due at claim time, so a
 * message rescheduled into the future between selection and claim is
 * never sent early, and a cancelled message is never claimed.
 */
export async function claimScheduledMessage(id: string) {
  const db = await getDb();
  const claimNow = new Date();
  const claimed = await db.update(scheduledMessages)
    .set({ status: "processing", claimedAt: claimNow, attempts: sql`${scheduledMessages.attempts} + 1`, updatedAt: claimNow })
    .where(and(
      eq(scheduledMessages.id, id),
      eq(scheduledMessages.status, "pending"),
      lte(scheduledMessages.scheduledFor, claimNow),
    ))
    .returning();
  return claimed[0] ?? null;
}

const PROCESSING_LEASE_MS = 10 * 60_000;

/**
 * Reconcile rows stranded in "processing" by a worker that died after
 * claiming but before recording an outcome. Only a matching provider SID indicates
 * the send landed: mark sent without contacting the provider again.
 * Without that evidence, the outcome is unknown: mark failed and
 * never auto-retry, so an ambiguous provider outcome cannot duplicate.
 */
export async function recoverStrandedScheduledMessages(): Promise<{ recovered: number; markedSent: number }> {
  const db = await getDb();
  const staleBefore = new Date(Date.now() - PROCESSING_LEASE_MS);
  const stranded = await db.select().from(scheduledMessages)
    .where(and(eq(scheduledMessages.status, "processing"), lte(scheduledMessages.claimedAt, staleBefore)))
    .limit(100);
  let markedSent = 0;
  for (const row of stranded) {
    const [existingMessage] = await db.select({ id: messages.id, sid: messages.twilioSid, status: messages.providerStatus }).from(messages)
      .where(and(eq(messages.clientRequestId, row.clientRequestId), eq(messages.businessId, row.businessId),
        eq(messages.conversationId, row.conversationId), eq(messages.direction, "outbound"))).limit(1);
    if (existingMessage?.sid && !["failed", "undelivered", "unknown", "canceled"].includes(existingMessage.status ?? "")) {
      await db.update(scheduledMessages).set({
        status: "sent",
        messageId: existingMessage.id,
        sentAt: row.sentAt ?? new Date(),
        lastError: null,
        updatedAt: new Date(),
      }).where(and(eq(scheduledMessages.id, row.id), eq(scheduledMessages.status, "processing")));
      markedSent++;
      logInfo("scheduled.recovered_sent", { scheduledId: row.id });
    } else {
      await db.update(scheduledMessages).set({
        status: "failed",
        lastError: "Worker interrupted before the outcome was confirmed. Not retried automatically.",
        updatedAt: new Date(),
      }).where(and(eq(scheduledMessages.id, row.id), eq(scheduledMessages.status, "processing")));
      logWarn("scheduled.recovered_failed", { scheduledId: row.id });
    }
  }
  return { recovered: stranded.length, markedSent };
}

export async function recordWorkerHeartbeat(input: {
  workerName: string;
  processed: number;
  error?: string | null;
}) {
  try {
    const db = await getDb();
    const now = new Date();
    await db
      .insert(workerHeartbeats)
      .values({
        workerName: input.workerName,
        lastSeenAt: now,
        lastProcessed: input.processed,
        lastError: input.error ? input.error.slice(0, 300) : null,
        updatedAt: now,
      })
      .onConflictDoUpdate({
        target: workerHeartbeats.workerName,
        set: {
          lastSeenAt: now,
          lastProcessed: input.processed,
          lastError: input.error ? input.error.slice(0, 300) : null,
          updatedAt: now,
        },
      });
  } catch {
    // Heartbeat persistence is best-effort and must never break job execution.
  }
}

export async function processDueScheduledMessages(limit = 25): Promise<{ processed: number; sent: number; failed: number; recovered: number }> {
  const db = await getDb();
  const { recovered } = await recoverStrandedScheduledMessages();
  const now = new Date();
  const candidates = await db.select({ id: scheduledMessages.id }).from(scheduledMessages)
    .where(and(eq(scheduledMessages.status, "pending"), lte(scheduledMessages.scheduledFor, now)))
    .orderBy(asc(scheduledMessages.scheduledFor))
    .limit(Math.min(100, Math.max(1, limit)));

  let processed = 0;
  let sent = 0;
  let failed = 0;
  for (const candidate of candidates) {
    const row = await claimScheduledMessage(candidate.id);
    if (!row) continue;
    processed++;

    // Authorization is rechecked at send time: if the creator was removed
    // from the business (or lost send_messages permission) after scheduling,
    // the message must not deliver.
    const [creator] = await db.select({ id: businessMemberships.id, role: businessMemberships.role }).from(businessMemberships)
      .where(and(
        eq(businessMemberships.businessId, row.businessId),
        eq(businessMemberships.userId, row.createdByUserId),
        eq(businessMemberships.status, "active"),
      )).limit(1);
    if (!creator || !roleHasPermission(creator.role, "send_messages")) {
      await db.update(scheduledMessages).set({
        status: "cancelled",
        cancelledAt: new Date(),
        lastError: creator ? "Creator no longer has permission to send messages." : "Creator is no longer a business member.",
        updatedAt: new Date(),
      }).where(eq(scheduledMessages.id, row.id));
      failed++;
      logWarn("scheduled.creator_removed", { scheduledId: row.id });
      continue;
    }

    const [business] = await db.select({ slug: businesses.slug }).from(businesses).where(eq(businesses.id, row.businessId)).limit(1);
    const activeConfig = await getRuntimeTelecomConfig();
    if (row.accountSid && activeConfig.accountSid && row.accountSid !== activeConfig.accountSid) {
      await db.update(scheduledMessages).set({
        status: "failed",
        lastError: "ACCOUNT_CHANGED: Scheduled message paused because the connected Twilio account changed.",
        updatedAt: new Date(),
      }).where(eq(scheduledMessages.id, row.id));
      failed++;
      logWarn("scheduled.account_changed", { scheduledId: row.id });
      continue;
    }
    // One bad row (deleted attachment, provider outage) must never abort
    // the rest of the batch: mark it failed and continue.
    let outcome: Awaited<ReturnType<typeof sendOutboundSms>>;
    try {
      outcome = await sendOutboundSms({
      user: { id: row.createdByUserId, email: "", name: row.createdByName },
      businessId: row.businessId,
      businessSlug: business?.slug ?? "",
      conversationId: row.conversationId,
      body: row.body,
      attachmentIds: row.attachmentIds ?? [],
        clientRequestId: row.clientRequestId,
      });
    } catch (error) {
      await db.update(scheduledMessages).set({
        status: "failed",
        lastError: `SEND_ERROR: ${error instanceof Error ? error.message : "send failed"}`.slice(0, 500),
        updatedAt: new Date(),
      }).where(eq(scheduledMessages.id, row.id));
      failed++;
      logWarn("scheduled.send_error", { scheduledId: row.id });
      continue;
    }

    if (outcome.ok) {
      await db.update(scheduledMessages).set({
        status: "sent",
        messageId: outcome.messageId,
        sentAt: new Date(),
        lastError: null,
        updatedAt: new Date(),
      }).where(eq(scheduledMessages.id, row.id));
      sent++;
      logInfo("scheduled.sent", { scheduledId: row.id });
    } else {
      await db.update(scheduledMessages).set({
        status: "failed",
        lastError: `${outcome.code}: ${outcome.error}`.slice(0, 500),
        updatedAt: new Date(),
      }).where(eq(scheduledMessages.id, row.id));
      failed++;
      logWarn("scheduled.failed", { scheduledId: row.id, code: outcome.code });
    }
  }
  return { processed, sent, failed, recovered };
}

