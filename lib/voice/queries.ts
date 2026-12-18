import { and, desc, eq } from "drizzle-orm";
import { calls, conversations } from "@/db/schema";
import { getDb } from "@/lib/db";
import { formatPhoneDisplay } from "@/lib/phone";
import type { CallQualitySummary } from "@/lib/voice/quality";
import { enrichCellularQuality } from "@/lib/voice/cellular-quality";
import type { CallDetailDto, CallDto } from "@/lib/voice/types";

export async function getCallByClientId(clientCallId: string) {
  const db = await getDb();
  const [row] = await db.select().from(calls).where(eq(calls.clientCallId, clientCallId)).limit(1);
  return row ?? null;
}

export async function getCallByParentSid(parentSid: string) {
  const db = await getDb();
  const [row] = await db.select({ id: calls.id, status: calls.status, twilioChildSid: calls.twilioChildSid,
    startedAt: calls.startedAt, answeredAt: calls.answeredAt, endedAt: calls.endedAt,
    durationSeconds: calls.durationSeconds, errorCode: calls.errorCode, updatedAt: calls.updatedAt })
    .from(calls).where(eq(calls.twilioParentSid, parentSid)).limit(1);
  return row ?? null;
}

/** Active-call UI needs only status; diagnostics remain on the full detail path. */
export async function getCallStatusById(businessId: string, id: string) {
  const db = await getDb();
  const [row] = await db.select({ id: calls.id, status: calls.status }).from(calls)
    .where(and(eq(calls.id, id), eq(calls.businessId, businessId))).limit(1);
  return row ?? null;
}

export async function getCallById(id: string) {
  const db = await getDb();
  const [row] = await db.select().from(calls).where(eq(calls.id, id)).limit(1);
  return row ?? null;
}

export async function getConversationByPhone(businessId: string, remotePhoneE164: string) {
  const db = await getDb();
  const [row] = await db
    .select()
    .from(conversations)
    .where(and(eq(conversations.businessId, businessId), eq(conversations.remotePhoneE164, remotePhoneE164)))
    .limit(1);
  return row ?? null;
}

export async function saveCallQualitySummary(callId: string, summary: CallQualitySummary) {
  const db = await getDb();
  await db.update(calls).set({ qualitySummary: summary, updatedAt: new Date() }).where(eq(calls.id, callId));
}

function iso(value: Date | null): string | null {
  return value ? value.toISOString() : null;
}

function toDto(
  row: typeof calls.$inferSelect,
  displayName: string | null,
): CallDto {
  return {
    id: row.id,
    conversationId: row.conversationId,
    displayName,
    phone: row.remotePhoneE164,
    phoneDisplay: formatPhoneDisplay(row.remotePhoneE164),
    direction: row.direction ?? "outbound",
    kind: row.kind ?? "human",
    mode: row.mode ?? "browser",
    status: row.status ?? "initiated",
    startedAt: iso(row.startedAt),
    answeredAt: iso(row.answeredAt),
    endedAt: iso(row.endedAt),
    durationSeconds: row.durationSeconds,
    initiatedByName: row.initiatedByName,
    createdAt: row.createdAt.toISOString(),
  };
}

/** Most recent human calls, newest first. Internal diagnostics only. */
export async function listRecentCalls(businessId: string, limit = 50): Promise<CallDto[]> {
  const db = await getDb();
  const rows = await db
    .select({ call: calls, displayName: conversations.displayName })
    .from(calls)
    .leftJoin(conversations, eq(conversations.id, calls.conversationId))
    .where(eq(calls.businessId, businessId))
    .orderBy(desc(calls.createdAt))
    .limit(Math.min(Math.max(limit, 1), 100));
  return rows.map(({ call, displayName }) => toDto(call, displayName ?? null));
}

export async function getCallDetailById(businessId: string, id: string): Promise<CallDetailDto | null> {
  const db = await getDb();
  const [row] = await db
    .select({ call: calls, displayName: conversations.displayName })
    .from(calls)
    .leftJoin(conversations, eq(conversations.id, calls.conversationId))
    .where(and(eq(calls.id, id), eq(calls.businessId, businessId)))
    .limit(1);
  if (!row) return null;
  const cellularQuality = await enrichCellularQuality(row.call);
  return {
    ...toDto(row.call, row.displayName ?? null),
    twilioParentSid: row.call.twilioParentSid,
    twilioChildSid: row.call.twilioChildSid,
    cellularBridgeMode: row.call.cellularBridgeMode,
    conferenceSid: row.call.conferenceSid,
    cellularQuality,
    errorCode: row.call.errorCode,
    errorMessage: row.call.errorMessage,
    qualitySummary: row.call.qualitySummary ?? null,
  };
}
