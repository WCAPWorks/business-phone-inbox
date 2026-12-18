import { asc, eq } from "drizzle-orm";
import { calls, contacts, conversations, messages } from "@/db/schema";
import { getDb } from "@/lib/db";

function csvCell(value: string | number | null | undefined): string {
  const raw = value === null || value === undefined ? "" : String(value);
  // Neutralize spreadsheet formula injection: cells starting with =, +, -,
  // @, | or % (after optional whitespace) get a leading apostrophe so
  // spreadsheet apps treat them as text. Customer message bodies are
  // attacker-controlled, so this matters for messages exports.
  const text = /^[\s]*[=+\-@|%]/.test(raw) ? `'${raw}` : raw;
  return /[",\n\r]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

function toCsv(headers: string[], rows: Array<Array<string | number | null | undefined>>): string {
  return [headers.join(","), ...rows.map((row) => row.map(csvCell).join(","))].join("\n") + "\n";
}

export const EXPORT_TYPES = ["contacts", "messages", "calls"] as const;
export type ExportType = (typeof EXPORT_TYPES)[number];

const MAX_ROWS = 5000;

/**
 * Portable CSV exports for the operator's own data. Credentials, tokens and
 * auth secrets are never included. Row-capped with a `truncated` flag rather
 * than silently omitting data.
 */
export async function exportCsv(businessId: string, type: ExportType): Promise<{ csv: string; truncated: boolean; rows: number }> {
  const db = await getDb();
  if (type === "contacts") {
    const rows = await db.select().from(contacts).where(eq(contacts.businessId, businessId))
      .orderBy(asc(contacts.createdAt)).limit(MAX_ROWS + 1);
    const page = rows.slice(0, MAX_ROWS);
    return {
      csv: toCsv(
        ["phone_e164", "display_name", "email", "company", "tags", "notes", "created_at"],
        page.map((r) => [r.phoneE164, r.displayName, r.email, r.company, (r.tags ?? []).join(";"), r.notes, r.createdAt.toISOString()]),
      ),
      truncated: rows.length > MAX_ROWS,
      rows: page.length,
    };
  }
  if (type === "calls") {
    const rows = await db.select().from(calls).where(eq(calls.businessId, businessId))
      .orderBy(asc(calls.createdAt)).limit(MAX_ROWS + 1);
    const page = rows.slice(0, MAX_ROWS);
    return {
      csv: toCsv(
        ["created_at", "direction", "status", "remote_phone_e164", "caller_id_e164", "duration_seconds", "mode", "initiated_by_name"],
        page.map((r) => [r.createdAt.toISOString(), r.direction, r.status, r.remotePhoneE164, r.callerIdE164, r.durationSeconds, r.mode, r.initiatedByName]),
      ),
      truncated: rows.length > MAX_ROWS,
      rows: page.length,
    };
  }
  const rows = await db.select({
    createdAt: messages.createdAt,
    direction: messages.direction,
    body: messages.body,
    providerStatus: messages.providerStatus,
    numSegments: messages.numSegments,
    sentByName: messages.sentByName,
    remotePhoneE164: conversations.remotePhoneE164,
  }).from(messages)
    .innerJoin(conversations, eq(messages.conversationId, conversations.id))
    .where(eq(messages.businessId, businessId))
    .orderBy(asc(messages.createdAt))
    .limit(MAX_ROWS + 1);
  const page = rows.slice(0, MAX_ROWS);
  return {
    csv: toCsv(
      ["created_at", "direction", "remote_phone_e164", "body", "provider_status", "num_segments", "sent_by_name"],
      page.map((r) => [r.createdAt.toISOString(), r.direction, r.remotePhoneE164, r.body, r.providerStatus, r.numSegments, r.sentByName]),
    ),
    truncated: rows.length > MAX_ROWS,
    rows: page.length,
  };
}
