import { and, count, eq, gte, sql } from "drizzle-orm";
import { calls, campaigns, messages, voicemails } from "@/db/schema";
import { getDb } from "@/lib/db";

/**
 * Installation-local usage counts for the selected period. These are counts
 * from this app's database, not provider invoices. Message segments are
 * summed from Twilio-reported num_segments where available (falling back to
 * 0 for rows without it); costs are never estimated here.
 */
export async function getUsage(businessId: string, days = 30) {
  const periodDays = Math.min(365, Math.max(1, Math.floor(days) || 30));
  const since = new Date(Date.now() - periodDays * 24 * 60 * 60 * 1000);
  const db = await getDb();

  const [msgRows, callRows, vmRows, campaignRows] = await Promise.all([
    db.select({
      direction: messages.direction,
      n: count(),
      segments: sql<number>`coalesce(sum(${messages.numSegments}), 0)`,
      media: sql<number>`coalesce(sum(${messages.numMedia}), 0)`,
    }).from(messages)
      .where(and(eq(messages.businessId, businessId), gte(messages.createdAt, since)))
      .groupBy(messages.direction),
    db.select({
      direction: calls.direction,
      n: count(),
      durationSeconds: sql<number>`coalesce(sum(${calls.durationSeconds}), 0)`,
    }).from(calls)
      .where(and(eq(calls.businessId, businessId), gte(calls.createdAt, since)))
      .groupBy(calls.direction),
    db.select({ n: count() }).from(voicemails)
      .where(and(eq(voicemails.businessId, businessId), gte(voicemails.createdAt, since))),
    db.select({ n: count() }).from(campaigns)
      .where(and(eq(campaigns.businessId, businessId), gte(campaigns.createdAt, since))),
  ]);

  const inbound = msgRows.find((r) => r.direction === "inbound");
  const outbound = msgRows.find((r) => r.direction === "outbound");
  const outboundCalls = callRows.find((r) => r.direction === "outbound");
  const inboundCalls = callRows.find((r) => r.direction === "inbound");

  return {
    periodDays,
    since: since.toISOString(),
    messages: {
      inbound: inbound?.n ?? 0,
      outbound: outbound?.n ?? 0,
      segments: Number(inbound?.segments ?? 0) + Number(outbound?.segments ?? 0),
      media: Number(inbound?.media ?? 0) + Number(outbound?.media ?? 0),
    },
    calls: {
      outbound: outboundCalls?.n ?? 0,
      inbound: inboundCalls?.n ?? 0,
      durationSeconds: Number(outboundCalls?.durationSeconds ?? 0) + Number(inboundCalls?.durationSeconds ?? 0),
    },
    voicemails: vmRows[0]?.n ?? 0,
    campaigns: campaignRows[0]?.n ?? 0,
    note: "Counts from this installation's database. Telecommunications charges are billed by your provider; check your provider account for actual charges.",
  };
}
