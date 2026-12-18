import { and, eq, sql } from "drizzle-orm";
import { conversations, messages, sendRequests } from "@/db/schema";
import { applyCampaignStatusCallback } from "@/lib/campaigns/status";
import { getDb } from "@/lib/db";
import { isOptOutError, mapTwilioStatus } from "@/lib/twilio/status";
import { acceptsStatus } from "@/lib/twilio/status-sql";
import type { TwilioFormParams } from "@/lib/twilio/validate";

export async function applyStatusCallback(params: TwilioFormParams) {
  const sid = params.MessageSid || params.SmsSid;
  const status = (params.MessageStatus || params.SmsStatus)?.toLowerCase();
  if (!sid || !status) return { updated: false };
  // Also handles campaign SIDs reaching the ordinary callback endpoint.
  const campaign = await applyCampaignStatusCallback(params);
  const db = await getDb();
  const errorCode = params.ErrorCode || null;
  const now = new Date();
  const delivery = mapTwilioStatus(status);
  const [message] = await db.update(messages).set({
    providerStatus: status, errorCode,
    errorMessage: errorCode ? params.ErrorMessage || null : messages.errorMessage,
    sentAt: delivery === "sent" || delivery === "delivered" ? sql`coalesce(${messages.sentAt}, ${now.toISOString()}::timestamptz)` : messages.sentAt,
    deliveredAt: delivery === "delivered" ? now : messages.deliveredAt,
    numSegments: params.NumSegments ? Number(params.NumSegments) : messages.numSegments,
  }).where(and(eq(messages.twilioSid, sid), acceptsStatus(messages.providerStatus, status)))
    .returning({ conversationId: messages.conversationId });
  if (message && isOptOutError(errorCode)) {
    await db.update(conversations).set({ optedOutAt: now, optOutType: "provider", updatedAt: now })
      .where(and(eq(conversations.id, message.conversationId), sql`${conversations.optedOutAt} IS NULL`));
  }
  const sends = await db.update(sendRequests).set({ state: delivery, errorCode, updatedAt: now })
    .where(and(eq(sendRequests.twilioSid, sid), acceptsStatus(sendRequests.state, status)))
    .returning({ id: sendRequests.id });
  return { updated: Boolean(message || sends.length || campaign.updated) };
}
