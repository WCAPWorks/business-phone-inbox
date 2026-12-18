import { and, eq, inArray, ne, sql } from "drizzle-orm";
import { campaignRecipients, campaigns } from "@/db/schema";
import { getDb } from "@/lib/db";
import { suppressPhone } from "@/lib/campaigns/suppression";
import { logInfo } from "@/lib/logging";
import { isOptOutError } from "@/lib/twilio/status";
import type { TwilioFormParams } from "@/lib/twilio/validate";

// Recipient delivery updates are forward-only. Terminal, skipped, cancelled,
// and reconciliation-required rows never move on callback input.
const ACTIVE = new Set(["sending", "sent"]);

function mapRecipientStatus(status: string): "sent" | "delivered" | "undelivered" | "failed" | null {
  const value = status.toLowerCase();
  if (value === "delivered" || value === "read") return "delivered";
  if (value === "undelivered") return "undelivered";
  if (value === "failed" || value === "canceled") return "failed";
  if (value === "sent") return "sent";
  return null;
}

export async function applyCampaignStatusCallback(params: TwilioFormParams) {
  const sid = params.MessageSid || params.SmsSid;
  const status = params.MessageStatus || params.SmsStatus;
  if (!sid || !status) return { updated: false };
  const next = mapRecipientStatus(status);
  if (!next) return { updated: false };
  const db = await getDb();
  const errorCode = params.ErrorCode || null;
  const now = new Date();
  const [row] = await db.update(campaignRecipients).set({
    sendStatus: next, twilioErrorCode: errorCode,
    twilioErrorDetail: errorCode ? (params.ErrorMessage || null)?.slice(0, 500) ?? null : campaignRecipients.twilioErrorDetail,
    sentAt: sql`coalesce(${campaignRecipients.sentAt}, ${now.toISOString()}::timestamptz)`,
    deliveredAt: next === "delivered" ? now : campaignRecipients.deliveredAt,
    failedAt: next === "failed" || next === "undelivered" ? now : campaignRecipients.failedAt,
    updatedAt: now,
  }).where(and(eq(campaignRecipients.twilioSid, sid), inArray(campaignRecipients.sendStatus, [...ACTIVE]), ne(campaignRecipients.sendStatus, next)))
    .returning({ id: campaignRecipients.id, campaignId: campaignRecipients.campaignId, phoneE164: campaignRecipients.phoneE164 });
  if (!row) return { updated: false };
  if (isOptOutError(errorCode)) {
    const [campaign] = await db.select({ businessId: campaigns.businessId }).from(campaigns).where(eq(campaigns.id, row.campaignId)).limit(1);
    if (!campaign) return { updated: true };
    await suppressPhone({
      businessId: campaign.businessId,
      phone: row.phoneE164,
      reason: "Twilio 21610 delivery callback",
      source: "twilio_error_21610",
      twilioSid: sid,
    });
  }
  logInfo("campaign.status.updated", { nextStatus: next });
  return { updated: true };
}
