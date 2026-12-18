import { sql, type AnyColumn } from "drizzle-orm";

/** SQL equivalent of shouldAcceptStatusUpdate, evaluated under the row lock
 * acquired by UPDATE, so concurrent callbacks cannot overwrite newer state. */
export function acceptsStatus(column: AnyColumn, incoming: string) {
  const value = incoming.toLowerCase();
  const rank = sql`CASE lower(${column})
    WHEN 'queued' THEN 1 WHEN 'accepted' THEN 2 WHEN 'scheduled' THEN 2
    WHEN 'sending' THEN 3 WHEN 'sent' THEN 4 WHEN 'unknown' THEN 6
    WHEN 'delivered' THEN 10 WHEN 'read' THEN 10 WHEN 'undelivered' THEN 10
    WHEN 'failed' THEN 10 WHEN 'canceled' THEN 10 ELSE 0 END`;
  const incomingRanks: Record<string, number> = { queued: 1, accepted: 2, scheduled: 2, sending: 3, sent: 4, unknown: 6,
    delivered: 10, read: 10, undelivered: 10, failed: 10, canceled: 10 };
  return sql`(lower(${column}) <> ${value}
    AND lower(${column}) NOT IN ('delivered','read','undelivered','failed','canceled')
    AND ${rank} <= ${incomingRanks[value] ?? 5})`;
}
