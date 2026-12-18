import { and, eq } from "drizzle-orm";
import { conversations, smsSuppressions, suppressionEvents } from "@/db/schema";
import { newId } from "@/lib/crypto";
import { getDb } from "@/lib/db";
import { normalizeToE164 } from "@/lib/phone";

export type SuppressionInput = {
  businessId: string;
  phone: string;
  reason?: string | null;
  source: string;
  twilioSid?: string | null;
  actor?: string | null;
};

function requireE164(phone: string) {
  const e164 = normalizeToE164(phone);
  if (!e164) throw new Error("Invalid phone number for suppression.");
  return e164;
}

// A number is suppressed when the permanent suppression table says so. Legacy
// per-conversation opt-outs are honored too and self-heal into the table so
// the suppression list stays the single authority going forward.
export async function isSuppressed(businessId: string, rawPhone: string): Promise<boolean> {
  const phone = normalizeToE164(rawPhone);
  if (!phone) return false;
  const db = await getDb();
  const [row] = await db
    .select()
    .from(smsSuppressions)
    .where(and(eq(smsSuppressions.businessId, businessId), eq(smsSuppressions.phoneE164, phone)))
    .limit(1);
  if (row) return row.suppressed;
  const [conversation] = await db
    .select({ optedOutAt: conversations.optedOutAt })
    .from(conversations)
    .where(and(eq(conversations.businessId, businessId), eq(conversations.remotePhoneE164, phone)))
    .limit(1);
  if (conversation?.optedOutAt) {
    await suppressPhone({
      businessId,
      phone,
      reason: "backfilled from conversation opt-out",
      source: "backfill_conversation_optout",
    });
    return true;
  }
  return false;
}

export async function getSuppression(businessId: string, rawPhone: string) {
  const phone = normalizeToE164(rawPhone);
  if (!phone) return null;
  const db = await getDb();
  const [row] = await db
    .select()
    .from(smsSuppressions)
    .where(and(eq(smsSuppressions.businessId, businessId), eq(smsSuppressions.phoneE164, phone)))
    .limit(1);
  return row ?? null;
}

// Idempotent: repeat deliveries of the same STOP do not append duplicate
// events. Importing a customer NEVER calls unsuppressPhone.
export async function suppressPhone(input: SuppressionInput) {
  const phone = requireE164(input.phone);
  const db = await getDb();
  const now = new Date();
  const scope = and(eq(smsSuppressions.businessId, input.businessId), eq(smsSuppressions.phoneE164, phone));
  const [existing] = await db.select().from(smsSuppressions).where(scope).limit(1);
  if (existing?.suppressed) return existing;
  if (existing) {
    await db
      .update(smsSuppressions)
      .set({
        suppressed: true,
        reason: input.reason ?? existing.reason,
        source: input.source,
        twilioSid: input.twilioSid ?? existing.twilioSid,
        updatedBy: input.actor ?? existing.updatedBy,
        updatedAt: now,
      })
      .where(scope);
  } else {
    try {
      await db.insert(smsSuppressions).values({
        businessId: input.businessId,
        phoneE164: phone,
        suppressed: true,
        reason: input.reason ?? null,
        source: input.source,
        twilioSid: input.twilioSid ?? null,
        updatedBy: input.actor ?? null,
        createdAt: now,
        updatedAt: now,
      });
    } catch {
      // Lost a concurrent insert race: the other writer's row wins and this
      // delivery is still recorded as suppressed below.
      const scopeRace = and(eq(smsSuppressions.businessId, input.businessId), eq(smsSuppressions.phoneE164, phone));
      const [raced] = await db.select().from(smsSuppressions).where(scopeRace).limit(1);
      if (raced?.suppressed) return raced;
      await db
        .update(smsSuppressions)
        .set({ suppressed: true, reason: input.reason ?? null, source: input.source, updatedAt: now })
        .where(scopeRace);
      return (
        (await db.select().from(smsSuppressions).where(scopeRace).limit(1))[0] ?? null
      );
    }
  }
  await db.insert(suppressionEvents).values({
    id: newId(),
    businessId: input.businessId,
    phoneE164: phone,
    event: "suppressed",
    reason: input.reason ?? null,
    source: input.source,
    twilioSid: input.twilioSid ?? null,
    createdBy: input.actor ?? null,
    createdAt: now,
  });
  const [row] = await db
    .select()
    .from(smsSuppressions)
    .where(and(eq(smsSuppressions.businessId, input.businessId), eq(smsSuppressions.phoneE164, phone)))
    .limit(1);
  return row ?? null;
}

// Only an explicit START/re-subscribe signal or a deliberate manual action may
// clear suppression. Normal conversation, re-imports, bookings, edits, and
// send failures must never call this.
export async function unsuppressPhone(input: SuppressionInput) {
  const phone = requireE164(input.phone);
  const db = await getDb();
  const now = new Date();
  const scope = and(eq(smsSuppressions.businessId, input.businessId), eq(smsSuppressions.phoneE164, phone));
  const [existing] = await db.select().from(smsSuppressions).where(scope).limit(1);
  if (!existing || !existing.suppressed) return existing ?? null;
  await db
    .update(smsSuppressions)
    .set({
      suppressed: false,
      reason: input.reason ?? existing.reason,
      source: input.source,
      twilioSid: input.twilioSid ?? existing.twilioSid,
      updatedBy: input.actor ?? existing.updatedBy,
      updatedAt: now,
    })
    .where(scope);
  await db.insert(suppressionEvents).values({
    id: newId(),
    businessId: input.businessId,
    phoneE164: phone,
    event: "unsuppressed",
    reason: input.reason ?? null,
    source: input.source,
    twilioSid: input.twilioSid ?? null,
    createdBy: input.actor ?? null,
    createdAt: now,
  });
  const [row] = await db
    .select()
    .from(smsSuppressions)
    .where(and(eq(smsSuppressions.businessId, input.businessId), eq(smsSuppressions.phoneE164, phone)))
    .limit(1);
  return row ?? null;
}
