import { createHmac, timingSafeEqual } from "node:crypto";
import { and, eq, inArray, lt, sql } from "drizzle-orm";
import { attachments } from "@/db/schema";
import { getDb } from "@/lib/db";
import { getEnv } from "@/lib/env";
import { getRuntimeTelecomConfig } from "@/lib/twilio/runtime-config";

function signatureWithSecret(secret: string, id: string, expires: string) {
  return createHmac("sha256", secret).update(`mms-media:${id}:${expires}`).digest("hex");
}

function signature(id: string, expires: string) {
  const secret = getEnv().TWILIO_AUTH_TOKEN;
  if (!secret) throw new Error("Media signing is not configured.");
  return signatureWithSecret(secret, id, expires);
}

export function providerMediaUrl(id: string) {
  const env = getEnv();
  const expires = String(Math.floor(Date.now() / 1000) + 3600);
  return `${(env.TWILIO_WEBHOOK_BASE_URL ?? env.APP_ORIGIN).replace(/\/$/, "")}/api/twilio/media/${id}?expires=${expires}&token=${signature(id, expires)}`;
}

export async function providerMediaUrlAsync(id: string) {
  const env = getEnv();
  const config = await getRuntimeTelecomConfig();
  if (!config.authToken) throw new Error("Media signing is not configured.");
  const expires = String(Math.floor(Date.now() / 1000) + 3600);
  return `${(env.TWILIO_WEBHOOK_BASE_URL ?? env.APP_ORIGIN).replace(/\/$/, "")}/api/twilio/media/${id}?expires=${expires}&token=${signatureWithSecret(config.authToken, id, expires)}`;
}

export function validMediaToken(id: string, url: URL) {
  const expires = url.searchParams.get("expires") ?? "";
  const token = url.searchParams.get("token") ?? "";
  if (!/^\d{10}$/.test(expires) || Number(expires) < Date.now() / 1000 || Number(expires) > Date.now() / 1000 + 3600 || !/^[a-f0-9]{64}$/.test(token)) return false;
  return timingSafeEqual(Buffer.from(token), Buffer.from(signature(id, expires)));
}

export async function validMediaTokenAsync(id: string, url: URL) {
  const expires = url.searchParams.get("expires") ?? "";
  const token = url.searchParams.get("token") ?? "";
  if (!/^\d{10}$/.test(expires) || Number(expires) < Date.now() / 1000 || Number(expires) > Date.now() / 1000 + 3600 || !/^[a-f0-9]{64}$/.test(token)) return false;
  const config = await getRuntimeTelecomConfig();
  if (!config.authToken) return false;
  return timingSafeEqual(Buffer.from(token), Buffer.from(signatureWithSecret(config.authToken, id, expires)));
}
export async function loadSendAttachments(ids: string[], conversationId: string, userId: string) {
  if (!ids.length) return [];
  if (ids.length > 3 || new Set(ids).size !== ids.length || ids.some((id) => !/^[a-f0-9-]{36}$/i.test(id))) throw Object.assign(new Error("Invalid attachments."), { status: 400 });
  const db = await getDb();
  const rows = await db.select({ id: attachments.id, contentType: attachments.contentType }).from(attachments)
    .where(and(inArray(attachments.id, ids), eq(attachments.conversationId, conversationId), eq(attachments.userId, userId)));
  if (rows.length !== ids.length) throw Object.assign(new Error("Attachment unavailable. Attach it again."), { status: 400 });
  return ids.map((id, index) => ({ attachmentId: id, index, contentType: rows.find((row) => row.id === id)!.contentType }));
}
export function imageResponse(data: Buffer, contentType: string, head = false) {
  return new Response(head ? null : new Uint8Array(data), { headers: {
    "Content-Type": contentType, "Content-Length": String(data.length),
    "Content-Disposition": `inline; filename="image.${contentType === "image/jpeg" ? "jpg" : contentType.split("/")[1]}"`,
    "Cache-Control": "private, no-store, max-age=0", "X-Content-Type-Options": "nosniff",
    "Content-Security-Policy": "default-src 'none'; sandbox", "Referrer-Policy": "no-referrer",
  } });
}

// Reclaim abandoned drafts on subsequent uploads. Referenced images remain private
// and available for message history; conversation deletion cascades to all images.
export async function pruneAbandonedAttachments(userId: string) {
  const db = await getDb();
  await db.delete(attachments).where(and(
    eq(attachments.userId, userId),
    lt(attachments.createdAt, new Date(Date.now() - 24 * 3600_000)),
    sql`not exists (select 1 from messages m where m.conversation_id = ${attachments.conversationId} and m.media @> jsonb_build_array(jsonb_build_object('attachmentId', ${attachments.id}::text)))`,
  ));
}
