import { and, count, desc, eq } from "drizzle-orm";
import { voicemails } from "@/db/schema";
import { resolveInboundBusinessByPhone } from "@/lib/business/access";
import { upsertContactByPhone } from "@/lib/contacts/service";
import { newId } from "@/lib/crypto";
import { getDb } from "@/lib/db";
import { getRuntimeTelecomConfig } from "@/lib/twilio/runtime-config";
import { logInfo, logWarn } from "@/lib/logging";
import { readLimited } from "@/lib/media/validation";
import { notifyVoicemail } from "@/lib/push/notify";
import { normalizeToE164 } from "@/lib/phone";
import type { TwilioFormParams } from "@/lib/twilio/validate";
import { getConversationByPhone } from "@/lib/voice/queries";

function asSeconds(value: string | undefined): number | null {
  if (value == null || value === "") return null;
  const parsed = Number.parseInt(value, 10);
  return Number.isFinite(parsed) && parsed >= 0 && parsed <= 24 * 60 * 60 ? parsed : null;
}

/**
 * Persist a voicemail from a verified Twilio recording callback. Deduplicated
 * by RecordingSid (the <Record> action and recordingStatusCallback can both
 * deliver). Only the RecordingSid is stored; playback always goes through an
 * authenticated server-side fetch, never a public URL.
 */
export async function saveVoicemailFromCallback(params: TwilioFormParams): Promise<{ saved: boolean; duplicate?: boolean }> {
  const recordingSid = params.RecordingSid?.trim();
  const fromE164 = normalizeToE164(params.From ?? "");
  const toE164 = normalizeToE164(params.To ?? "");
  if (!recordingSid || !fromE164 || !toE164) {
    logWarn("voicemail.missing_fields", {});
    return { saved: false };
  }
  let resolved: Awaited<ReturnType<typeof resolveInboundBusinessByPhone>>;
  try {
    resolved = await resolveInboundBusinessByPhone(toE164);
  } catch {
    logWarn("voicemail.unknown_number", {});
    return { saved: false };
  }
  const db = await getDb();
  const [existing] = await db.select({ id: voicemails.id }).from(voicemails)
    .where(eq(voicemails.recordingSid, recordingSid)).limit(1);
  if (existing) return { saved: false, duplicate: true };

  const conversation = await getConversationByPhone(resolved.business.id, fromE164);
  const now = new Date();
  const inserted = await db.insert(voicemails).values({
    id: newId(),
    businessId: resolved.business.id,
    businessPhoneNumberId: resolved.phone.id,
    conversationId: conversation?.id ?? null,
    fromE164,
    toE164,
    twilioCallSid: params.CallSid ?? null,
    recordingSid,
    durationSeconds: asSeconds(params.RecordingDuration),
    status: "new",
    createdAt: now,
    updatedAt: now,
  }).onConflictDoNothing().returning({ id: voicemails.id });
  if (!inserted[0]) return { saved: false, duplicate: true };

  void upsertContactByPhone({ businessId: resolved.business.id, phoneE164: fromE164 }).catch(() => undefined);
  logInfo("voicemail.saved", { businessId: resolved.business.id, voicemailId: inserted[0].id });
  await notifyVoicemail({
    businessId: resolved.business.id,
    businessSlug: resolved.business.slug,
    conversationId: conversation?.id ?? null,
    phone: fromE164,
  }).catch(() => undefined);
  return { saved: true };
}

export async function listVoicemails(businessId: string, limit = 50) {
  const db = await getDb();
  const rows = await db.select().from(voicemails)
    .where(eq(voicemails.businessId, businessId))
    .orderBy(desc(voicemails.createdAt))
    .limit(Math.min(200, Math.max(1, limit)));
  const [unheard] = await db.select({ n: count() }).from(voicemails)
    .where(and(eq(voicemails.businessId, businessId), eq(voicemails.status, "new")));
  return {
    items: rows.map((row) => ({
      id: row.id,
      fromE164: row.fromE164,
      toE164: row.toE164,
      conversationId: row.conversationId,
      durationSeconds: row.durationSeconds,
      status: row.status,
      listenedAt: row.listenedAt?.toISOString() ?? null,
      createdAt: row.createdAt.toISOString(),
    })),
    unheardCount: unheard?.n ?? 0,
  };
}

export async function getVoicemail(businessId: string, id: string) {
  const db = await getDb();
  const [row] = await db.select().from(voicemails)
    .where(and(eq(voicemails.id, id), eq(voicemails.businessId, businessId))).limit(1);
  return row ?? null;
}

export async function markVoicemailListened(businessId: string, id: string, userId: string) {
  const db = await getDb();
  await db.update(voicemails)
    .set({ status: "listened", listenedAt: new Date(), listenedByUserId: userId, updatedAt: new Date() })
    .where(and(eq(voicemails.id, id), eq(voicemails.businessId, businessId)));
}

/**
 * Fetch recording audio from Twilio with server-side credentials. The
 * recording URL is never exposed to clients; the web app streams the audio
 * body after workspace authorization.
 */
export async function fetchRecordingAudio(recordingSid: string): Promise<{ ok: boolean; body?: BodyInit | null; status: number }> {
  const config = await getRuntimeTelecomConfig();
  if (!config.accountSid || !config.authToken) return { ok: false, status: 503 };
  const url = `https://api.twilio.com/2010-04-01/Accounts/${encodeURIComponent(config.accountSid)}/Recordings/${encodeURIComponent(recordingSid)}.mp3`;
  const credentials = Buffer.from(`${config.accountSid}:${config.authToken}`).toString("base64");
  let response: Response;
  try {
    response = await fetch(url, {
      headers: { Authorization: `Basic ${credentials}` },
      signal: AbortSignal.timeout(15_000),
    });
  } catch {
    return { ok: false, status: 502 };
  }
  if (!response.ok) return { ok: false, status: response.status === 404 ? 404 : 502 };
  // Bound buffered audio (recordings cap at 180s; 25 MB is generous headroom)
  // so a hostile or broken upstream cannot exhaust server memory.
  try {
    const data = await readLimited(response.body, 25_000_000);
    return { ok: true, body: new Uint8Array(data), status: 200 };
  } catch {
    return { ok: false, status: 502 };
  }
}
