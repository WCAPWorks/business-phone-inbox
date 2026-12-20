import { and, asc, desc, eq, ne } from "drizzle-orm";
import { auditEvents, businessPhoneNumbers, businesses } from "@/db/schema";
import { BusinessError } from "@/lib/business/access";
import { getDb } from "@/lib/db";
import { newId } from "@/lib/crypto";
import { destinationRejection, normalizeToE164, phonesMatch } from "@/lib/phone";
import { validateAccentColor, DEFAULT_ACCENT_COLOR } from "@/lib/branding";

function httpError(status: number, code: string, message: string) {
  return new BusinessError(status, code, message);
}

export const VOICE_MODES = ["disabled", "external_receptionist", "in_app"] as const;
export type VoiceMode = (typeof VOICE_MODES)[number];
export const AFTER_HOURS_BEHAVIORS = ["voicemail", "forwarding", "external_receptionist"] as const;
export type AfterHoursBehavior = (typeof AFTER_HOURS_BEHAVIORS)[number];

export function normalizeVoiceMode(value: string | null | undefined): VoiceMode {
  return (VOICE_MODES as readonly string[]).includes(value ?? "") ? (value as VoiceMode) : "disabled";
}

export async function getWorkspaceSettings(businessId: string) {
  const db = await getDb();
  const [row] = await db.select().from(businesses).where(eq(businesses.id, businessId)).limit(1);
  if (!row) throw httpError(404, "BUSINESS_NOT_FOUND", "Business not found.");
  return {
    id: row.id,
    name: row.name,
    slug: row.slug,
    timeZone: row.timeZone,
    voiceMode: normalizeVoiceMode(row.voiceMode),
    voiceForwardingE164: row.voiceForwardingE164,
    voiceRingTimeoutSeconds: row.voiceRingTimeoutSeconds,
    businessHours: row.businessHours ?? null,
    afterHoursBehavior: row.afterHoursBehavior,
    voicemailGreetingUrl: row.voicemailGreetingUrl,
    accentColor: row.accentColor ?? DEFAULT_ACCENT_COLOR,
    updatedAt: row.updatedAt.toISOString(),
  };
}

export type WorkspaceSettingsPatch = {
  name?: string;
  timeZone?: string;
  voiceMode?: VoiceMode;
  voiceForwardingE164?: string | null;
  voiceRingTimeoutSeconds?: number;
  businessHours?: Record<string, [string, string] | null> | null;
  afterHoursBehavior?: AfterHoursBehavior;
  voicemailGreetingUrl?: string | null;
  accentColor?: string;
};

function validateBusinessHours(input: Record<string, [string, string] | null> | null) {
  if (input === null) return null;
  const days = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"];
  const out: Record<string, [string, string] | null> = {};
  for (const day of days) {
    const value = input[day];
    if (value === undefined || value === null) {
      out[day] = null;
    } else if (Array.isArray(value) && value.length === 2 && /^\d{2}:\d{2}$/.test(value[0]) && /^\d{2}:\d{2}$/.test(value[1])) {
      out[day] = [value[0], value[1]];
    } else {
      throw httpError(400, "BAD_BUSINESS_HOURS", "Business hours must use HH:MM times such as 09:00 to 17:00.");
    }
  }
  return out;
}

function isPrivateOrLocalHost(rawHost: string): boolean {
  const host = rawHost.toLowerCase().replace(/^\[|\]$/g, "");
  if (!host || host === "localhost" || host.endsWith(".localhost") || host.endsWith(".local") || host.endsWith(".internal")) {
    return true;
  }
  const ipv4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
  if (ipv4) {
    const a = Number(ipv4[1]);
    const b = Number(ipv4[2]);
    if (a === 0 || a === 10 || a === 127) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
  }
  if (host === "::1" || host === "::" || host.startsWith("fe80:") || host.startsWith("fc") || host.startsWith("fd") || host.startsWith("::ffff:127.") || host.startsWith("::ffff:10.") || host.startsWith("::ffff:169.254.") || host.startsWith("::ffff:192.168.")) {
    return true;
  }
  return false;
}

function validateGreetingUrl(raw: string): string | null {
  const url = raw.trim();
  if (!url) return null;
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw httpError(400, "BAD_GREETING_URL", "The voicemail greeting must be a valid https URL.");
  }
  if (parsed.protocol !== "https:") {
    throw httpError(400, "BAD_GREETING_URL", "The voicemail greeting must be an https URL.");
  }
  if (parsed.username || parsed.password) {
    throw httpError(400, "BAD_GREETING_URL", "The voicemail greeting URL must not include credentials.");
  }
  if (isPrivateOrLocalHost(parsed.hostname)) {
    throw httpError(400, "BAD_GREETING_URL", "The voicemail greeting must point to a public https address.");
  }
  return parsed.toString();
}

export async function updateWorkspaceSettings(businessId: string, patch: WorkspaceSettingsPatch) {
  const db = await getDb();
  const current = await getWorkspaceSettings(businessId);
  const set: Partial<typeof businesses.$inferInsert> = { updatedAt: new Date() };
  if (patch.name !== undefined) {
    const name = patch.name.trim().slice(0, 80);
    if (!name) throw httpError(400, "BAD_NAME", "Business name cannot be empty.");
    set.name = name;
  }
  if (patch.accentColor !== undefined) {
    const accent = validateAccentColor(patch.accentColor);
    if (!accent) {
      throw httpError(400, "BAD_ACCENT_COLOR", "Choose an accent colour preset or a hex colour such as #2563eb with enough contrast for white button text.");
    }
    set.accentColor = accent;
  }
  if (patch.timeZone !== undefined) {
    const timeZone = patch.timeZone.trim().slice(0, 64);
    try {
      Intl.DateTimeFormat(undefined, { timeZone });
    } catch {
      throw httpError(400, "BAD_TIME_ZONE", "That time zone is not recognized.");
    }
    set.timeZone = timeZone;
  }
  if (patch.voiceMode !== undefined) {
    if (!(VOICE_MODES as readonly string[]).includes(patch.voiceMode)) {
      throw httpError(400, "BAD_VOICE_MODE", "Choose a valid incoming-call mode.");
    }
    set.voiceMode = patch.voiceMode;
  }
  if (patch.voiceForwardingE164 !== undefined) {
    if (patch.voiceForwardingE164 === null || patch.voiceForwardingE164.trim() === "") {
      set.voiceForwardingE164 = null;
    } else {
      const normalized = normalizeToE164(patch.voiceForwardingE164);
      if (!normalized) throw httpError(400, "BAD_FORWARDING_NUMBER", "Enter the forwarding number in international format, for example +1 555 010 0000.");
      // Forwarding to one of this workspace's own numbers re-enters this
      // webhook and recurses paid legs; premium/international toll abuse
      // is refused by the same destination policy as outbound calls.
      const ownPhones = await listBusinessPhones(businessId);
      if (ownPhones.some((phone) => phonesMatch(phone.phoneE164, normalized))) {
        throw httpError(400, "BAD_FORWARDING_NUMBER", "The forwarding number cannot be one of this business's own numbers.");
      }
      const rejection = destinationRejection(normalized);
      if (rejection) throw httpError(400, "BAD_FORWARDING_NUMBER", rejection);
      set.voiceForwardingE164 = normalized;
    }
  }
  if (patch.voiceRingTimeoutSeconds !== undefined) {
    const seconds = Math.floor(patch.voiceRingTimeoutSeconds);
    if (!Number.isFinite(seconds) || seconds < 5 || seconds > 60) {
      throw httpError(400, "BAD_RING_TIMEOUT", "Ring time must be between 5 and 60 seconds.");
    }
    set.voiceRingTimeoutSeconds = seconds;
  }
  if (patch.businessHours !== undefined) set.businessHours = validateBusinessHours(patch.businessHours);
  if (patch.afterHoursBehavior !== undefined) {
    if (!(AFTER_HOURS_BEHAVIORS as readonly string[]).includes(patch.afterHoursBehavior)) {
      throw httpError(400, "BAD_AFTER_HOURS", "Choose a valid after-hours behavior.");
    }
    set.afterHoursBehavior = patch.afterHoursBehavior;
  }
  if (patch.voicemailGreetingUrl !== undefined) {
    set.voicemailGreetingUrl = validateGreetingUrl(patch.voicemailGreetingUrl ?? "");
  }
  void current;
  await db.update(businesses).set(set).where(eq(businesses.id, businessId));
  return getWorkspaceSettings(businessId);
}

export async function listBusinessPhones(businessId: string) {
  const db = await getDb();
  const rows = await db.select().from(businessPhoneNumbers)
    .where(eq(businessPhoneNumbers.businessId, businessId))
    .orderBy(desc(businessPhoneNumbers.isPrimary), businessPhoneNumbers.createdAt);
  return rows;
}

export async function addBusinessPhone(input: {
  businessId: string;
  phoneE164: string;
  twilioPhoneNumberSid?: string | null;
  makePrimary?: boolean;
  voiceEnabled?: boolean;
  smsEnabled?: boolean;
  actorUserId?: string;
}) {
  const phoneE164 = normalizeToE164(input.phoneE164);
  if (!phoneE164) throw httpError(400, "BAD_PHONE", "Enter the number in international format, for example +1 555 010 0000.");
  const trimmedSid = input.twilioPhoneNumberSid?.trim() || null;
  if (trimmedSid && !/^PN[0-9a-fA-F]{32}$/.test(trimmedSid)) {
    throw httpError(400, "BAD_PHONE_SID", "Enter a valid Twilio phone number SID (PN followed by 32 hex characters).");
  }
  const db = await getDb();
  const now = new Date();
  const newIdValue = newId();
  // One transaction, existing numbers locked first: the insert lands
  // before any primary is cleared, so a duplicate or invalid add can
  // never leave the workspace with no primary or two primaries.
  const insertedRow = await db.transaction(async (tx) => {
    await tx.select({ id: businessPhoneNumbers.id }).from(businessPhoneNumbers)
      .where(eq(businessPhoneNumbers.businessId, input.businessId))
      .orderBy(asc(businessPhoneNumbers.id))
      .for("update");
    if (trimmedSid) {
      const [existingSid] = await tx
        .select({ id: businessPhoneNumbers.id })
        .from(businessPhoneNumbers)
        .where(eq(businessPhoneNumbers.twilioPhoneNumberSid, trimmedSid))
        .limit(1);
      if (existingSid) {
        throw httpError(409, "PHONE_SID_TAKEN", "That Twilio phone number SID is already connected to a workspace.");
      }
    }
    const inserted = await tx.insert(businessPhoneNumbers).values({
      id: newIdValue,
      businessId: input.businessId,
      phoneE164,
      twilioPhoneNumberSid: trimmedSid,
      voiceEnabled: input.voiceEnabled ?? true,
      smsEnabled: input.smsEnabled ?? true,
      isPrimary: Boolean(input.makePrimary),
      createdAt: now,
      updatedAt: now,
    }).onConflictDoNothing().returning();
    if (!inserted[0]) throw httpError(409, "PHONE_TAKEN", "That phone number is already connected to a workspace.");
    if (input.makePrimary) {
      await tx.update(businessPhoneNumbers)
        .set({ isPrimary: false, updatedAt: now })
        .where(and(eq(businessPhoneNumbers.businessId, input.businessId), ne(businessPhoneNumbers.id, newIdValue)));
    }
    await tx.insert(auditEvents).values({
      id: newId(),
      businessId: input.businessId,
      userId: input.actorUserId ?? null,
      action: "business_phone.added",
      targetType: "business_phone",
      targetId: newIdValue,
      outcome: input.makePrimary ? "primary" : "ok",
      createdAt: now,
    });
    return inserted[0];
  });
  return insertedRow;
}

export async function removeBusinessPhone(input: { businessId: string; phoneId: string; actorUserId?: string }) {
  const db = await getDb();
  const now = new Date();
  // Lock every number row for this business, then decide: concurrent
  // removals serialize here and can never strand the workspace with
  // zero numbers or a missing primary. App rows only: removing a
  // number never touches Twilio routing or external configuration.
  await db.transaction(async (tx) => {
    const rows = await tx.select().from(businessPhoneNumbers)
      .where(eq(businessPhoneNumbers.businessId, input.businessId))
      .orderBy(asc(businessPhoneNumbers.createdAt))
      .for("update");
    const target = rows.find((row) => row.id === input.phoneId);
    if (!target) throw httpError(404, "NOT_FOUND", "Phone number not found.");
    if (rows.length <= 1) {
      throw httpError(409, "LAST_NUMBER", "A business needs at least one phone number. Connect a replacement first, then remove this one.");
    }
    await tx.delete(businessPhoneNumbers).where(and(
      eq(businessPhoneNumbers.id, input.phoneId),
      eq(businessPhoneNumbers.businessId, input.businessId),
    ));
    if (target.isPrimary) {
      const rest = rows.filter((row) => row.id !== input.phoneId);
      if (rest[0]) {
        await tx.update(businessPhoneNumbers).set({ isPrimary: true, updatedAt: now }).where(and(
          eq(businessPhoneNumbers.id, rest[0].id),
          eq(businessPhoneNumbers.businessId, input.businessId),
        ));
      }
    }
    await tx.insert(auditEvents).values({
      id: newId(),
      businessId: input.businessId,
      userId: input.actorUserId ?? null,
      action: "business_phone.removed",
      targetType: "business_phone",
      targetId: input.phoneId,
      outcome: target.isPrimary ? "primary_promoted_next" : "ok",
      createdAt: now,
    });
  });
  return { ok: true as const };
}
