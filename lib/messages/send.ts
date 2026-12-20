import { requireSmsPhone } from "@/lib/business/access";
import { loadSendAttachments, providerMediaUrlAsync } from "@/lib/media/server";
import { and, eq, sql } from "drizzle-orm";
import { conversations, messages, sendRequests } from "@/db/schema";
import { VALIDITY_PERIOD_SECONDS } from "@/lib/constants";
import { newId, sha256Hex } from "@/lib/crypto";
import { getDb } from "@/lib/db";
import { getEnv } from "@/lib/env";
import { getRuntimeTelecomConfig } from "@/lib/twilio/runtime-config";
import { syncContactForConversation } from "@/lib/contacts/service";
import { logError, logInfo, logWarn } from "@/lib/logging";
import { notifyOutbound } from "@/lib/push/notify";
import { assertSendRateLimit } from "@/lib/security/rate-limit";
import { estimateSegments } from "@/lib/twilio/segmentation";
import { assertLiveSendAllowedAsync, getSmsProviderAsync } from "@/lib/twilio/get-provider";
import { toDto } from "@/lib/messages/queries";
import type { MessageDto } from "@/lib/messages/types";
import { webhookUrl } from "@/lib/twilio/validate";
import { isOptOutError, mapTwilioStatus } from "@/lib/twilio/status";
import { previewText } from "@/lib/time";
import type { AppUser } from "@/lib/auth/session";

export type SendCommand = {
  user: AppUser;
  businessId: string;
  businessSlug: string;
  conversationId: string;
  body: string;
  attachmentIds?: string[];
  clientRequestId: string;
};

export type SendOutcome =
  | { ok: true; messageId: string; sendRequestId: string; state: string; live: boolean; replayed: boolean; message?: MessageDto }
  | { ok: false; error: string; code: string; status: number; sendRequestId?: string; state?: string };

function uuidLike(value: string) {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);
}

export async function sendOutboundSms(command: SendCommand, schedule?: (work: () => Promise<void>) => void): Promise<SendOutcome> {
  const env = getEnv();
  const body = command.body.replace(/\r\n/g, "\n").trim();
  const attachmentIds = command.attachmentIds ?? [];
  if (!body && !attachmentIds.length) {
    return { ok: false, error: "Message cannot be empty.", code: "EMPTY_BODY", status: 400 };
  }
  if (!uuidLike(command.clientRequestId)) {
    return { ok: false, error: "Invalid client request id.", code: "BAD_CLIENT_REQUEST_ID", status: 400 };
  }

  const estimate = estimateSegments(body, { smartEncode: true });
  if (estimate.segments > env.MAX_SMS_SEGMENTS_PER_MESSAGE) {
    return {
      ok: false,
      error: `This message would send ${estimate.segments} SMS segments. Shorten it to ${env.MAX_SMS_SEGMENTS_PER_MESSAGE} or fewer.`,
      code: "TOO_MANY_SEGMENTS",
      status: 400,
    };
  }

  let runtimeConfig: Awaited<ReturnType<typeof assertLiveSendAllowedAsync>>;
  try {
    runtimeConfig = await assertLiveSendAllowedAsync();
  } catch {
    return {
      ok: false,
      error: "Live texting is turned off right now. Turn it on in Settings → Phone connection when you're ready.",
      code: "LIVE_SEND_DISABLED",
      status: 403,
    };
  }

  const db = await getDb();
  const [conversation] = await db
    .select({ id: conversations.id, businessId: conversations.businessId, remotePhoneE164: conversations.remotePhoneE164, optedOutAt: conversations.optedOutAt })
    .from(conversations)
    .where(and(eq(conversations.id, command.conversationId), eq(conversations.businessId, command.businessId)))
    .limit(1);
  const fromPhone = await requireSmsPhone(command.businessId);
  if (!conversation) {
    return { ok: false, error: "Conversation not found.", code: "NOT_FOUND", status: 404 };
  }
  if (conversation.optedOutAt) {
    return { ok: false, error: "This number has opted out of SMS.", code: "OPTED_OUT", status: 409 };
  }

  const media = await loadSendAttachments(attachmentIds, command.conversationId, command.user.id);
  const payloadHash = sha256Hex(media.length ? JSON.stringify([body, attachmentIds]) : body);
  const now = new Date();
  const claimed = await claimSendRequest({
    businessId: command.businessId,
    clientRequestId: command.clientRequestId,
    userId: command.user.id,
    conversationId: conversation.id,
    destinationE164: conversation.remotePhoneE164,
    body,
    payloadHash,
    now,
  });

  if (claimed.kind === "existing") {
    if (claimed.row.bodyHash !== payloadHash || claimed.row.userId !== command.user.id || claimed.row.conversationId !== command.conversationId) {
      return { ok: false, error: "Request id already used for another message.", code: "IDEMPOTENCY_CONFLICT", status: 409 };
    }
    logInfo("sms.send.replay", { sendRequestId: claimed.row.id, state: claimed.row.state });
    const [existingMessage] = claimed.row.twilioSid
      ? await db.select({ id: messages.id }).from(messages).where(eq(messages.twilioSid, claimed.row.twilioSid)).limit(1)
      : await db
          .select({ id: messages.id })
          .from(messages)
          .where(eq(messages.clientRequestId, command.clientRequestId))
          .limit(1);
    // Only a genuinely accepted send may replay as success. A failed,
    // unknown, or still-attempting claim must never report "sent":
    // scheduled-message reconciliation trusts this result.
    if (!existingMessage && !claimed.row.twilioSid) {
      if (claimed.row.state === "failed") {
        return { ok: false, error: "This message was already attempted and did not send.", code: "SEND_FAILED", status: 409, sendRequestId: claimed.row.id, state: claimed.row.state };
      }
      if (claimed.row.state === "unknown") {
        return { ok: false, error: "This message outcome is unknown and needs reconciliation; it was not resent.", code: "SEND_UNKNOWN", status: 409, sendRequestId: claimed.row.id, state: claimed.row.state };
      }
      if (claimed.row.state === "prepared" || claimed.row.state === "sending") {
        // Genuine concurrent duplicate (double tap): the first attempt is
        // claimed and still running. Wait briefly for its outcome instead
        // of failing the duplicate outright; a stuck attempt still
        // reports honestly after the wait.
        for (let attempt = 0; attempt < 30; attempt += 1) {
          await new Promise((resolve) => setTimeout(resolve, 100));
          const [fresh] = await db.select({ id: messages.id }).from(messages)
            .where(eq(messages.clientRequestId, command.clientRequestId)).limit(1);
          if (fresh) {
            return { ok: true, messageId: fresh.id, sendRequestId: claimed.row.id, state: "accepted", live: runtimeConfig.liveSendEnabled, replayed: true };
          }
          const [row] = await db.select({ state: sendRequests.state }).from(sendRequests)
            .where(eq(sendRequests.id, claimed.row.id)).limit(1);
          if (row && row.state !== "prepared" && row.state !== "sending") break;
        }
        const [stuck] = await db.select({ state: sendRequests.state }).from(sendRequests)
          .where(eq(sendRequests.id, claimed.row.id)).limit(1);
        if (stuck?.state === "sending") {
          return { ok: false, error: "This message is still being sent.", code: "SEND_IN_PROGRESS", status: 409, sendRequestId: claimed.row.id, state: stuck.state };
        }
        if (stuck?.state === "failed") {
          return { ok: false, error: "This message was already attempted and did not send.", code: "SEND_FAILED", status: 409, sendRequestId: claimed.row.id, state: stuck.state };
        }
        if (stuck?.state === "unknown") {
          return { ok: false, error: "This message outcome is unknown and needs reconciliation; it was not resent.", code: "SEND_UNKNOWN", status: 409, sendRequestId: claimed.row.id, state: stuck.state };
        }
        return { ok: false, error: "This message was prepared but never sent.", code: "SEND_NOT_ATTEMPTED", status: 409, sendRequestId: claimed.row.id, state: stuck?.state ?? claimed.row.state };
      }
      return { ok: false, error: "This message was prepared but never sent.", code: "SEND_NOT_ATTEMPTED", status: 409, sendRequestId: claimed.row.id, state: claimed.row.state };
    }
    return {
      ok: true,
      messageId: existingMessage?.id ?? claimed.row.id,
      sendRequestId: claimed.row.id,
      state: claimed.row.state,
      live: runtimeConfig.liveSendEnabled,
      replayed: true,
    };
  }

  try {
    await assertSendRateLimit(command.user.id, conversation.id);
  } catch (error) {
    await db
      .update(sendRequests)
      .set({
        state: "failed",
        errorCode: "RATE_LIMIT",
        errorMessage: error instanceof Error ? error.message : "Rate limited",
        updatedAt: new Date(),
      })
      .where(eq(sendRequests.id, claimed.row.id));
    return {
      ok: false,
      error: error instanceof Error ? error.message : "Rate limited",
      code: "RATE_LIMIT",
      status: 429,
      sendRequestId: claimed.row.id,
      state: "failed",
    };
  }

  await db
    .update(sendRequests)
    .set({ state: "sending", providerAttemptedAt: new Date(), updatedAt: new Date() })
    .where(eq(sendRequests.id, claimed.row.id));

  const provider = await getSmsProviderAsync();
  const live = provider.id === "twilio";
  const currentConfig = await getRuntimeTelecomConfig();
  const mediaUrls = media.length
    ? await Promise.all(media.map((item) => providerMediaUrlAsync(item.attachmentId)))
    : undefined;
  const result = await provider.send({
    to: conversation.remotePhoneE164,
    from: fromPhone.phoneE164,
    messagingServiceSid: currentConfig.messagingServiceSid || undefined,
    body,
    statusCallback: webhookUrl("/api/twilio/status"),
    validityPeriod: VALIDITY_PERIOD_SECONDS,
    smartEncoded: true,
    mediaUrl: mediaUrls,
  });

  if (result.kind === "accepted") {
    const messageId = newId();
    const createdAt = result.dateCreated ?? new Date();
    try {
      await db.insert(messages).values({
        id: messageId,
        businessId: conversation.businessId,
        conversationId: conversation.id,
        direction: "outbound",
        body,
        twilioSid: result.sid,
        clientRequestId: command.clientRequestId,
        providerStatus: result.status || "queued",
        numSegments: result.numSegments ?? estimate.segments,
        sentByUserId: command.user.id,
        sentByName: command.user.name,
        numMedia: media.length,
        media,
        createdAt,
        providerCreatedAt: createdAt,
        sentAt: mapTwilioStatus(result.status) === "sent" || mapTwilioStatus(result.status) === "delivered" ? createdAt : null,
      });
    } catch {
      logWarn("sms.send.message_insert_conflict", { sendRequestId: claimed.row.id });
      const [dup] = await db
        .select({ id: messages.id })
        .from(messages)
        .where(eq(messages.clientRequestId, command.clientRequestId))
        .limit(1);
      await db
        .update(sendRequests)
        .set({ state: "accepted", twilioSid: result.sid, updatedAt: new Date() })
        .where(eq(sendRequests.id, claimed.row.id));
      return {
        ok: true,
        messageId: dup?.id ?? messageId,
        sendRequestId: claimed.row.id,
        state: "accepted",
        live,
        replayed: true,
      };
    }

    await db
      .update(sendRequests)
      .set({ state: "accepted", twilioSid: result.sid, updatedAt: new Date() })
      .where(eq(sendRequests.id, claimed.row.id));
    await db
      .update(conversations)
      .set({
        lastMessageAt: createdAt,
        lastMessagePreview: previewText(body || "Image"),
        lastMessageDirection: "outbound",
        updatedAt: new Date(),
      })
      .where(eq(conversations.id, conversation.id));
    logInfo("sms.send.accepted", { sendRequestId: claimed.row.id, live });
    const deliver = async () => {
      try {
        await notifyOutbound({ businessId: command.businessId, businessSlug: command.businessSlug,
          conversationId: conversation.id, sentByUserId: command.user.id, sentByName: command.user.name,
          phone: conversation.remotePhoneE164 });
      } catch { logWarn("push.after_send_failed", { businessId: command.businessId, category: "dispatch", final: true }); }
    };
    if (schedule) schedule(deliver);
    else await deliver();
    const providerStatus = result.status || "queued";
    const numSegments = result.numSegments ?? estimate.segments;
    return {
      ok: true,
      messageId,
      sendRequestId: claimed.row.id,
      state: "accepted",
      live,
      replayed: false,
      message: toDto(
        {
          id: messageId,
          direction: "outbound",
          body,
          createdAt,
          providerStatus,
          errorCode: null,
          errorMessage: null,
          sentByName: command.user.name,
          numMedia: media.length,
          media,
          numSegments,
        },
        command.businessSlug,
      ),
    };
  }

  if (result.kind === "rejected") {
    await db
      .update(sendRequests)
      .set({
        state: "failed",
        errorCode: result.errorCode ?? null,
        errorMessage: result.errorMessage,
        updatedAt: new Date(),
      })
      .where(eq(sendRequests.id, claimed.row.id));
    const messageId = newId();
    await db.insert(messages).values({
      id: messageId,
      businessId: conversation.businessId,
      conversationId: conversation.id,
      direction: "outbound",
      body,
      clientRequestId: command.clientRequestId,
      providerStatus: "failed",
      errorCode: result.errorCode ?? null,
      errorMessage: result.errorMessage,
      sentByUserId: command.user.id,
      sentByName: command.user.name,
      numMedia: media.length,
      media,
      createdAt: new Date(),
    });
    if (isOptOutError(result.errorCode)) {
      await db
        .update(conversations)
        .set({ optedOutAt: new Date(), optOutType: "provider", updatedAt: new Date() })
        .where(eq(conversations.id, conversation.id));
    }
    logInfo("sms.send.rejected", { sendRequestId: claimed.row.id, errorCode: result.errorCode });
    return {
      ok: false,
      error: result.errorMessage,
      code: result.errorCode ?? "TWILIO_REJECTED",
      status: 502,
      sendRequestId: claimed.row.id,
      state: "failed",
    };
  }

  await db
    .update(sendRequests)
    .set({
      state: "unknown",
      errorMessage: result.errorMessage,
      updatedAt: new Date(),
    })
    .where(eq(sendRequests.id, claimed.row.id));
  const messageId = newId();
  await db.insert(messages).values({
    id: messageId,
    businessId: conversation.businessId,
    conversationId: conversation.id,
    direction: "outbound",
    body,
    clientRequestId: command.clientRequestId,
    providerStatus: "unknown",
    errorMessage: "Delivery status unknown. Check before retrying.",
    sentByUserId: command.user.id,
    sentByName: command.user.name,
    numMedia: media.length,
    media,
    createdAt: new Date(),
  });
  await db
    .update(conversations)
    .set({
      lastMessageAt: new Date(),
      lastMessagePreview: previewText(body || "Image"),
      lastMessageDirection: "outbound",
      updatedAt: new Date(),
    })
    .where(eq(conversations.id, conversation.id));
  logError("sms.send.unknown", { sendRequestId: claimed.row.id });
  return {
    ok: false,
    error: "Delivery status unknown. Check before retrying.",
    code: "UNKNOWN_OUTCOME",
    status: 202,
    sendRequestId: claimed.row.id,
    state: "unknown",
  };
}

async function claimSendRequest(input: {
  businessId: string;
  clientRequestId: string;
  userId: string;
  conversationId: string;
  destinationE164: string;
  body: string;
  now: Date;
  payloadHash: string;
}) {
  const db = await getDb();
  const id = newId();
  try {
    const inserted = await db
      .insert(sendRequests)
      .values({
        id,
        businessId: input.businessId,
        clientRequestId: input.clientRequestId,
        userId: input.userId,
        conversationId: input.conversationId,
        destinationE164: input.destinationE164,
        body: input.body,
        bodyHash: input.payloadHash,
        state: "prepared",
        createdAt: input.now,
        updatedAt: input.now,
      })
      .onConflictDoNothing()
      .returning();
    if (inserted[0]) return { kind: "claimed" as const, row: inserted[0] };
  } catch {
    logWarn("sms.send.claim_conflict", { clientRequestIdPresent: true });
  }
  const [existing] = await db
    .select()
    .from(sendRequests)
    .where(eq(sendRequests.clientRequestId, input.clientRequestId))
    .limit(1);
  if (!existing) {
    throw new Error("Failed to claim send request.");
  }
  return { kind: "existing" as const, row: existing };
}

export async function createConversationForOutbound(businessId: string, phoneE164: string) {
  const env = getEnv();
  if (!env.ALLOW_NEW_OUTBOUND) {
    throw Object.assign(new Error("New outbound conversations are disabled."), { status: 403, code: "NEW_OUTBOUND_DISABLED" });
  }
  const db = await getDb();
  const now = new Date();
  const id = newId();
  const inserted = await db
    .insert(conversations)
    .values({
      id,
      businessId,
      remotePhoneE164: phoneE164,
      createdAt: now,
      updatedAt: now,
    })
    .onConflictDoNothing()
    .returning();
  let conversation = inserted[0] ?? null;
  if (!conversation) {
    const [existing] = await db
      .select()
      .from(conversations)
      .where(and(eq(conversations.businessId, businessId), eq(conversations.remotePhoneE164, phoneE164)))
      .limit(1);
    conversation = existing ?? null;
  }
  if (!conversation) throw new Error("Failed to create conversation.");
  await syncContactForConversation({
    businessId,
    phoneE164: conversation.remotePhoneE164,
    displayName: conversation.displayName,
  });
  return conversation;
}

export { sql, and };
