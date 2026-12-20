import { and, eq } from "drizzle-orm";
import { messages, sendRequests } from "@/db/schema";
import { getPrimaryBusinessPhone } from "@/lib/business/access";
import { sha256Hex } from "@/lib/crypto";
import { getDb } from "@/lib/db";
import { logInfo } from "@/lib/logging";
import { getSmsProviderAsync } from "@/lib/twilio/get-provider";

export async function reconcileUnknownSend(sendRequestId: string, businessId: string) {
  const db = await getDb();
  const [row] = await db
    .select()
    .from(sendRequests)
    .where(and(eq(sendRequests.id, sendRequestId), eq(sendRequests.businessId, businessId)))
    .limit(1);
  if (!row) return { ok: false as const, error: "Send request not found." };
  if (row.state !== "unknown") {
    return { ok: true as const, state: row.state, twilioSid: row.twilioSid, matched: Boolean(row.twilioSid) };
  }
  const provider = await getSmsProviderAsync();
  const attempted = row.providerAttemptedAt ?? row.createdAt;
  const since = new Date(attempted.getTime() - 2 * 60_000);
  const until = new Date(attempted.getTime() + 10 * 60_000);
  const found = await provider.findRecentMessages({
    to: row.destinationE164,
    from: (await getPrimaryBusinessPhone(row.businessId)).phoneE164,
    since,
    until,
  });
  const hash = row.bodyHash;
  const matches = found.filter((item) => item.body != null && sha256Hex(item.body) === hash);
  if (matches.length !== 1) {
    logInfo("sms.reconcile.ambiguous", { sendRequestId, count: matches.length });
    return { ok: true as const, state: "unknown", twilioSid: null, matched: false };
  }
  const match = matches[0];
  await db
    .update(sendRequests)
    .set({ state: "reconciled", twilioSid: match.sid, updatedAt: new Date() })
    .where(eq(sendRequests.id, row.id));
  await db
    .update(messages)
    .set({
      twilioSid: match.sid,
      providerStatus: match.status,
      errorCode: match.errorCode,
    })
    .where(eq(messages.clientRequestId, row.clientRequestId));
  logInfo("sms.reconcile.matched", { sendRequestId });
  return { ok: true as const, state: "reconciled", twilioSid: match.sid, matched: true };
}
