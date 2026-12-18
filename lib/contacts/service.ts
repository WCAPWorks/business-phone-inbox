import { and, desc, eq, ilike, or, sql } from "drizzle-orm";
import { auditEvents, contacts } from "@/db/schema";
import { BusinessError } from "@/lib/business/access";
import { getDb } from "@/lib/db";
import { newId } from "@/lib/crypto";
import { logWarn } from "@/lib/logging";
import { normalizeToE164 } from "@/lib/phone";

function httpError(status: number, code: string, message: string) {
  return new BusinessError(status, code, message);
}

function toDto(row: typeof contacts.$inferSelect) {
  return {
    id: row.id,
    phoneE164: row.phoneE164,
    displayName: row.displayName,
    email: row.email,
    company: row.company,
    tags: row.tags ?? [],
    notes: row.notes,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

export async function upsertContactByPhone(input: {
  businessId: string;
  phoneE164: string;
  displayName?: string | null;
}) {
  const phoneE164 = normalizeToE164(input.phoneE164) ?? input.phoneE164;
  const db = await getDb();
  const now = new Date();
  const inserted = await db.insert(contacts).values({
    id: newId(),
    businessId: input.businessId,
    phoneE164,
    displayName: input.displayName?.trim().slice(0, 120) || null,
    createdAt: now,
    updatedAt: now,
  }).onConflictDoNothing().returning();
  if (inserted[0]) return toDto(inserted[0]);
  const [existing] = await db.select().from(contacts).where(and(
    eq(contacts.businessId, input.businessId),
    eq(contacts.phoneE164, phoneE164),
  )).limit(1);
  if (existing && input.displayName?.trim() && !existing.displayName) {
    const [updated] = await db.update(contacts)
      .set({ displayName: input.displayName.trim().slice(0, 120), updatedAt: now })
      .where(eq(contacts.id, existing.id))
      .returning();
    if (updated) return toDto(updated);
  }
  return existing ? toDto(existing) : null;
}

/** Best-effort address-book sync for conversation counterparties. A sync
 * failure must never fail message storage or sending. */
export async function syncContactForConversation(input: {
  businessId: string;
  phoneE164: string;
  displayName?: string | null;
}) {
  try {
    await upsertContactByPhone(input);
  } catch {
    logWarn("contact.sync_failed", { businessId: input.businessId });
  }
}

export async function listContacts(input: { businessId: string; query?: string; limit?: number; offset?: number }) {
  const db = await getDb();
  const limit = Math.min(200, Math.max(1, input.limit ?? 100));
  const offset = Math.max(0, input.offset ?? 0);
  const filters = [eq(contacts.businessId, input.businessId)];
  const q = input.query?.trim();
  if (q) {
    const like = `%${q.replace(/[%_\\]/g, "\\$&")}%`;
    const digits = q.replace(/\D/g, "");
    const phoneLike = digits.length >= 3 ? `%${digits}%` : null;
    filters.push(or(
      ilike(contacts.displayName, like),
      ilike(contacts.email, like),
      ilike(contacts.company, like),
      phoneLike ? sql`${contacts.phoneE164} LIKE ${phoneLike}` : sql`false`,
    )!);
  }
  const rows = await db.select().from(contacts).where(and(...filters))
    .orderBy(desc(contacts.updatedAt))
    .limit(limit + 1)
    .offset(offset);
  const page = rows.slice(0, limit);
  return { contacts: page.map(toDto), hasMore: rows.length > limit, limit, offset };
}

export async function createContact(input: {
  businessId: string;
  phoneE164: string;
  displayName?: string | null;
  email?: string | null;
  company?: string | null;
  tags?: string[];
  notes?: string | null;
}) {
  const phoneE164 = normalizeToE164(input.phoneE164);
  if (!phoneE164) throw httpError(400, "BAD_PHONE", "Enter the phone number in international format, for example +1 555 010 0000.");
  const db = await getDb();
  const now = new Date();
  const inserted = await db.insert(contacts).values({
    id: newId(),
    businessId: input.businessId,
    phoneE164,
    displayName: input.displayName?.trim().slice(0, 120) || null,
    email: input.email?.trim().slice(0, 254) || null,
    company: input.company?.trim().slice(0, 120) || null,
    tags: (input.tags ?? []).map((t) => t.trim().slice(0, 40)).filter(Boolean).slice(0, 20),
    notes: input.notes?.trim().slice(0, 4000) || null,
    createdAt: now,
    updatedAt: now,
  }).onConflictDoNothing().returning();
  if (!inserted[0]) throw httpError(409, "DUPLICATE_CONTACT", "A contact with this phone number already exists in this business.");
  return toDto(inserted[0]);
}

export async function updateContact(input: {
  businessId: string;
  contactId: string;
  actorUserId?: string;
  displayName?: string | null;
  email?: string | null;
  company?: string | null;
  tags?: string[];
  notes?: string | null;
}) {
  const db = await getDb();
  const set: Partial<typeof contacts.$inferInsert> = { updatedAt: new Date() };
  if (input.displayName !== undefined) set.displayName = input.displayName?.trim().slice(0, 120) || null;
  if (input.email !== undefined) set.email = input.email?.trim().slice(0, 254) || null;
  if (input.company !== undefined) set.company = input.company?.trim().slice(0, 120) || null;
  if (input.tags !== undefined) set.tags = input.tags.map((t) => t.trim().slice(0, 40)).filter(Boolean).slice(0, 20);
  if (input.notes !== undefined) set.notes = input.notes?.trim().slice(0, 4000) || null;
  const [updated] = await db.update(contacts).set(set).where(and(
    eq(contacts.id, input.contactId),
    eq(contacts.businessId, input.businessId),
  )).returning();
  if (!updated) throw httpError(404, "CONTACT_NOT_FOUND", "That contact was not found in this business.");
  if (input.actorUserId) {
    await db.insert(auditEvents).values({
      id: newId(),
      businessId: input.businessId,
      userId: input.actorUserId,
      action: "contact.updated",
      targetType: "contact",
      targetId: input.contactId,
      outcome: "ok",
      createdAt: new Date(),
    });
  }
  return toDto(updated);
}

export async function deleteContact(input: { businessId: string; contactId: string; actorUserId?: string }) {
  const db = await getDb();
  const deleted = await db.delete(contacts).where(and(
    eq(contacts.id, input.contactId),
    eq(contacts.businessId, input.businessId),
  )).returning({ id: contacts.id });
  if (!deleted[0]) throw httpError(404, "CONTACT_NOT_FOUND", "That contact was not found in this business.");
  if (input.actorUserId) {
    await db.insert(auditEvents).values({
      id: newId(),
      businessId: input.businessId,
      userId: input.actorUserId,
      action: "contact.deleted",
      targetType: "contact",
      targetId: input.contactId,
      outcome: "ok",
      createdAt: new Date(),
    });
  }
  return { ok: true as const };
}
