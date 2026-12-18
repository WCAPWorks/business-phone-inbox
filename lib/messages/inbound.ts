import { and, eq } from "drizzle-orm";
import { conversations, messages } from "@/db/schema";
import { resolveInboundBusinessByPhone, type BusinessRecord } from "@/lib/business/access";
import { newId } from "@/lib/crypto";
import { getDb } from "@/lib/db";
import { logError, logInfo, logWarn } from "@/lib/logging";
import { normalizeToE164 } from "@/lib/phone";
import { previewText } from "@/lib/time";
import { notifyInbound } from "@/lib/push/notify";
import { classifyOptOutBody, classifyOptOutType } from "@/lib/campaigns/optout";
import { syncContactForConversation } from "@/lib/contacts/service";
import { suppressPhone, unsuppressPhone } from "@/lib/campaigns/suppression";
import { inboundMedia, type TwilioFormParams } from "@/lib/twilio/validate";

export type InboundResult = {
  stored: boolean;
  duplicate: boolean;
  conversationId: string | null;
  messageId: string | null;
};

export async function handleInboundSms(params: TwilioFormParams, schedule?: (work: () => Promise<void>) => void): Promise<InboundResult> {
  const destination = await resolveInboundBusinessByPhone(params.To ?? "");
  if (!destination.phone.smsEnabled) {
    throw Object.assign(new Error("SMS is disabled for this business."), { status: 403, code: "SMS_DISABLED" });
  }
  const fromRaw = params.From ?? "";
  const from = normalizeToE164(fromRaw) ?? fromRaw;
  const body = params.Body ?? "";
  const sid = params.MessageSid || params.SmsSid;
  if (!sid) {
    throw Object.assign(new Error("Missing MessageSid"), { status: 400 });
  }
  // Twilio's explicit signal wins; exact-keyword body match is the fallback.
  // Ordinary sentences containing "stop" are not opt-outs.
  const signal = classifyOptOutType(params.OptOutType) ?? classifyOptOutBody(body);
  const db = await getDb();
  const now = new Date();
  const conversation = await upsertConversation({
    business: destination.business,
    phone: from,
    preview: previewText(body || (Number(params.NumMedia ?? "0") > 0 ? "Attachment" : "")),
    at: now,
    optOutType: signal === "stop" ? params.OptOutType || "keyword" : null,
  });
  const conversationId = conversation.id;

  const media = inboundMedia(params);
  const messageId = newId();
  const inserted = await db
      .insert(messages)
      .values({
        id: messageId,
        businessId: destination.business.id,
        conversationId,
        direction: "inbound",
        body,
        twilioSid: sid,
        providerStatus: "received",
        numMedia: media.numMedia,
        media: media.media,
        createdAt: now,
        providerCreatedAt: now,
      })
      .onConflictDoNothing()
      .returning({ id: messages.id });
  const stored = Boolean(inserted[0]);

  if (!stored) {
    const [existing] = await db.select({ id: messages.id, conversationId: messages.conversationId }).from(messages).where(eq(messages.twilioSid, sid)).limit(1);
    logInfo("sms.inbound.duplicate", { conversationId });
    return { stored: false, duplicate: true, conversationId: existing?.conversationId ?? conversationId, messageId: existing?.id ?? null };
  }

  // Suppression sync runs only for newly stored deliveries, AFTER the
  // dedup insert: a replayed older START must never undo a later STOP
  // (the duplicate branch above returns before this point).
  // Suppression sync runs for every delivery (including duplicates): it is
  // idempotent and independent of whether anyone opens the thread. Twilio
  // already sends the provider-level STOP confirmation, so we never reply.
  try {
    if (signal === "stop") {
      await suppressPhone({
        businessId: destination.business.id,
        phone: from,
        reason: "Inbound STOP",
        source: params.OptOutType ? "twilio_optout" : "keyword_fallback",
        twilioSid: sid,
      });
    } else if (signal === "start") {
      await unsuppressPhone({
        businessId: destination.business.id,
        phone: from,
        reason: "Inbound START",
        source: params.OptOutType ? "twilio_optin" : "keyword_optin",
        twilioSid: sid,
      });
    }
  } catch (error) {
    logError("sms.inbound.suppression_failed", { error: error instanceof Error ? error.message : "unknown" });
  }

  await db
    .update(conversations)
    .set({
      lastMessageAt: now,
      lastMessagePreview: previewText(body || (media.numMedia > 0 ? "Attachment" : "")),
      lastMessageDirection: "inbound",
      updatedAt: now,
      ...(signal === "stop"
        ? { optedOutAt: now, optOutType: params.OptOutType || "keyword" }
        : signal === "start"
          ? { optedOutAt: null, optOutType: null }
          : {}),
    })
    .where(eq(conversations.id, conversationId));

  await syncContactForConversation({
    businessId: destination.business.id,
    phoneE164: from,
    displayName: conversation.displayName,
  });

  logInfo("sms.inbound.stored", { conversationId });

  const deliver = async () => {
    try {
      await notifyInbound({ businessId: destination.business.id, businessSlug: destination.business.slug,
        conversationId, displayName: null, phone: from });
    } catch { logWarn("push.after_inbound_failed", { businessId: destination.business.id, category: "dispatch", final: true }); }
  };
  if (schedule) schedule(deliver);
  else await deliver();

  return { stored: true, duplicate: false, conversationId, messageId };
}

async function upsertConversation(input: {
  business: BusinessRecord;
  phone: string;
  preview: string;
  at: Date;
  optOutType: string | null;
}) {
  const db = await getDb();
  const inserted = await db
    .insert(conversations)
    .values({
      id: newId(),
      businessId: input.business.id,
      remotePhoneE164: input.phone,
      lastMessagePreview: input.preview,
      lastMessageDirection: "inbound",
      lastMessageAt: input.at,
      optedOutAt: input.optOutType ? input.at : null,
      optOutType: input.optOutType,
      createdAt: input.at,
      updatedAt: input.at,
    })
    .onConflictDoNothing()
    .returning({ id: conversations.id });
  if (inserted[0]) return { id: inserted[0].id, displayName: null };
  const [existing] = await db
    .select({ id: conversations.id, displayName: conversations.displayName })
    .from(conversations)
    .where(and(eq(conversations.businessId, input.business.id), eq(conversations.remotePhoneE164, input.phone)))
    .limit(1);
  if (!existing) {
    logError("sms.inbound.conversation_missing", {});
    throw Object.assign(new Error("Failed to persist conversation"), { status: 500 });
  }
  return existing;
}
