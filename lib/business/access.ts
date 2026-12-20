import { and, asc, count, desc, eq, inArray, sql } from "drizzle-orm";
import {
  authUsers,
  businessMemberships,
  businessPhoneNumbers,
  businesses,
  installationState,
  operatorVoiceProfiles,
  userWorkspacePreferences,
} from "@/db/schema";
import { roleHasPermission } from "@/lib/business/permissions";
import { getDb } from "@/lib/db";
import { getEnv } from "@/lib/env";
import { normalizeToE164, phonesMatch } from "@/lib/phone";

export type BusinessRole = "owner" | "admin" | "sales" | "member";

export type BusinessRecord = {
  id: string;
  name: string;
  slug: string;
  accentColor?: string;
  voiceMode?: string;
  updatedAt?: Date | string;
};

export type MembershipRecord = {
  id: string;
  businessId: string;
  userId: string;
  role: string;
  status: string;
  business: BusinessRecord;
};

export type BusinessAccess = {
  business: BusinessRecord;
  membership: { id: string; role: string; status: string };
};

export type BusinessPhone = {
  id: string;
  businessId: string;
  phoneE164: string;
  twilioPhoneNumberSid: string | null;
  voiceEnabled: boolean;
  smsEnabled: boolean;
  isPrimary: boolean;
};

export class BusinessError extends Error {
  status: number;
  code: string;
  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

function httpError(status: number, code: string, message: string) {
  return new BusinessError(status, code, message);
}

export async function listMemberships(userId: string): Promise<MembershipRecord[]> {
  const db = await getDb();
  const rows = await db
    .select({
      id: businessMemberships.id,
      businessId: businessMemberships.businessId,
      userId: businessMemberships.userId,
      role: businessMemberships.role,
      status: businessMemberships.status,
      businessName: businesses.name,
      businessSlug: businesses.slug,
      businessAccentColor: businesses.accentColor,
      businessVoiceMode: businesses.voiceMode,
      businessUpdatedAt: businesses.updatedAt,
    })
    .from(businessMemberships)
    .innerJoin(businesses, eq(businesses.id, businessMemberships.businessId))
    .where(and(eq(businessMemberships.userId, userId), eq(businessMemberships.status, "active")));
  return rows
    .map((row) => ({
      id: row.id,
      businessId: row.businessId,
      userId: row.userId,
      role: row.role,
      status: row.status,
      business: {
        id: row.businessId,
        name: row.businessName,
        slug: row.businessSlug,
        accentColor: row.businessAccentColor,
        voiceMode: row.businessVoiceMode,
        updatedAt: row.businessUpdatedAt,
      },
    }))
    .sort((a, b) => a.business.name.localeCompare(b.business.name));
}

export async function requireBusinessMembership(input: { userId: string; slug?: string; businessId?: string }): Promise<BusinessAccess> {
  const db = await getDb();
  const slug = input.slug?.trim().toLowerCase();
  if (!slug && !input.businessId) {
    throw httpError(400, "NO_WORKSPACE", "Choose a business workspace.");
  }
  const filters = slug ? eq(businesses.slug, slug) : eq(businesses.id, input.businessId!);
  const [row] = await db.select({
    business: {
      id: businesses.id,
      name: businesses.name,
      slug: businesses.slug,
      accentColor: businesses.accentColor,
      voiceMode: businesses.voiceMode,
      updatedAt: businesses.updatedAt,
    },
    membership: { id: businessMemberships.id, role: businessMemberships.role, status: businessMemberships.status },
  }).from(businesses).leftJoin(businessMemberships, and(
    eq(businessMemberships.businessId, businesses.id), eq(businessMemberships.userId, input.userId),
    eq(businessMemberships.status, "active"),
  )).where(filters).limit(1);
  if (!row) throw httpError(404, "BUSINESS_NOT_FOUND", "Business not found.");
  if (!row.membership) throw httpError(403, "NOT_A_MEMBER", "You do not have access to this business.");
  return { business: row.business, membership: row.membership };
}

export async function rememberWorkspace(userId: string, businessId: string) {
  const db = await getDb();
  // Fast path: this runs on workspace loads; skip the write entirely
  // when the preference already points at this business.
  const [current] = await db
    .select({ lastBusinessId: userWorkspacePreferences.lastBusinessId })
    .from(userWorkspacePreferences)
    .where(eq(userWorkspacePreferences.userId, userId))
    .limit(1);
  if (current?.lastBusinessId === businessId) return;
  await db.insert(userWorkspacePreferences)
    .values({ userId, lastBusinessId: businessId, updatedAt: new Date() })
    .onConflictDoUpdate({
      target: userWorkspacePreferences.userId,
      set: { lastBusinessId: businessId, updatedAt: new Date() },
      setWhere: sql`${userWorkspacePreferences.lastBusinessId} IS DISTINCT FROM ${businessId}::uuid`,
    });
}

export async function resolveDefaultWorkspace(userId: string, rememberedSlug?: string | null) {
  const memberships = await listMemberships(userId);
  if (memberships.length === 0) return null;
  const remembered = rememberedSlug?.trim().toLowerCase();
  if (remembered) {
    const match = memberships.find((item) => item.business.slug === remembered);
    if (match) return match;
  }
  const db = await getDb();
  const [pref] = await db
    .select({ lastBusinessId: userWorkspacePreferences.lastBusinessId })
    .from(userWorkspacePreferences)
    .where(eq(userWorkspacePreferences.userId, userId))
    .limit(1);
  if (pref?.lastBusinessId) {
    const match = memberships.find((item) => item.businessId === pref.lastBusinessId);
    if (match) return match;
  }
  return memberships[0] ?? null;
}

export async function getPrimaryBusinessPhone(businessId: string): Promise<BusinessPhone> {
  const db = await getDb();
  const [primary] = await db
    .select({ id: businessPhoneNumbers.id, businessId: businessPhoneNumbers.businessId,
      phoneE164: businessPhoneNumbers.phoneE164, twilioPhoneNumberSid: businessPhoneNumbers.twilioPhoneNumberSid,
      voiceEnabled: businessPhoneNumbers.voiceEnabled, smsEnabled: businessPhoneNumbers.smsEnabled, isPrimary: businessPhoneNumbers.isPrimary })
    .from(businessPhoneNumbers).where(eq(businessPhoneNumbers.businessId, businessId))
    .orderBy(desc(businessPhoneNumbers.isPrimary), businessPhoneNumbers.createdAt, businessPhoneNumbers.id).limit(1);
  if (!primary) {
    throw httpError(409, "NO_PRIMARY_PHONE", "No primary business phone is configured.");
  }
  return {
    id: primary.id,
    businessId: primary.businessId,
    phoneE164: primary.phoneE164,
    twilioPhoneNumberSid: primary.twilioPhoneNumberSid,
    voiceEnabled: primary.voiceEnabled,
    smsEnabled: primary.smsEnabled,
    isPrimary: primary.isPrimary,
  };
}

export async function requireVoicePhone(businessId: string) {
  const phone = await getPrimaryBusinessPhone(businessId);
  if (!phone.voiceEnabled) {
    throw httpError(403, "VOICE_DISABLED", "Voice calling is disabled for this business.");
  }
  return phone;
}

export async function requireSmsPhone(businessId: string) {
  const phone = await getPrimaryBusinessPhone(businessId);
  if (!phone.smsEnabled) {
    throw httpError(403, "SMS_DISABLED", "SMS is disabled for this business.");
  }
  return phone;
}

export async function resolveInboundBusinessByPhone(rawTo: string) {
  const to = normalizeToE164(rawTo) ?? rawTo;
  const db = await getDb();
  const rows = await db
    .select({
      phone: businessPhoneNumbers,
      business: { id: businesses.id, name: businesses.name, slug: businesses.slug, accentColor: businesses.accentColor, voiceMode: businesses.voiceMode },
    })
    .from(businessPhoneNumbers)
    .innerJoin(businesses, eq(businesses.id, businessPhoneNumbers.businessId));
  const match = rows.find((row) => phonesMatch(row.phone.phoneE164, to) || row.phone.phoneE164 === to);
  if (!match) {
    throw httpError(403, "UNKNOWN_BUSINESS_NUMBER", "Unexpected destination number.");
  }
  return {
    business: match.business,
    phone: {
      id: match.phone.id,
      businessId: match.phone.businessId,
      phoneE164: match.phone.phoneE164,
      twilioPhoneNumberSid: match.phone.twilioPhoneNumberSid,
      voiceEnabled: match.phone.voiceEnabled,
      smsEnabled: match.phone.smsEnabled,
      isPrimary: match.phone.isPrimary,
    } satisfies BusinessPhone,
  };
}

/**
   * True only when the number is this business's own SMS sending
   * (primary) number — the identical source/destination case that
   * must never be messaged or called. Numbers belonging to other
   * workspaces (or this workspace's other lines) are legitimate
   * destinations: Twilio supports messaging between distinct
   * numbers on the same account, and operators regularly test
   * between their own business lines.
   */
export async function isBusinessPrimaryPhone(businessId: string, rawPhone: string): Promise<boolean> {
  const phone = normalizeToE164(rawPhone);
  if (!phone) return false;
  try {
    const primary = await getPrimaryBusinessPhone(businessId);
    return phonesMatch(primary.phoneE164, phone);
  } catch {
    return false; // No primary configured: the send path reports that separately.
  }
}

export async function isBusinessPhone(rawPhone: string) {
  const phone = normalizeToE164(rawPhone);
  if (!phone) return false;
  const db = await getDb();
  const rows = await db.select({ phoneE164: businessPhoneNumbers.phoneE164 }).from(businessPhoneNumbers);
  return rows.some((row) => phonesMatch(row.phoneE164, phone) || row.phoneE164 === phone);
}

export type OperatorVoiceProfile = {
  userId: string;
  callbackPhoneE164: string | null;
  cellularCallingEnabled: boolean;
  preferredCallMode: string | null;
};

export async function getOperatorVoiceProfile(userId: string): Promise<OperatorVoiceProfile | null> {
  const db = await getDb();
  const [row] = await db.select().from(operatorVoiceProfiles).where(eq(operatorVoiceProfiles.userId, userId)).limit(1);
  if (!row) return null;
  return {
    userId: row.userId,
    callbackPhoneE164: row.callbackPhoneE164,
    cellularCallingEnabled: row.cellularCallingEnabled,
    preferredCallMode: row.preferredCallMode,
  };
}

export function maskCallback(phone: string | null | undefined) {
  if (!phone) return null;
  const digits = phone.replace(/\D/g, "");
  if (digits.length < 4) return null;
  return `***-***-${digits.slice(-4)}`;
}

export function operatorCallingStatus(profile: OperatorVoiceProfile | null) {
  return {
    cellularCallingEnabled: Boolean(profile?.cellularCallingEnabled && profile.callbackPhoneE164),
    callbackConfigured: Boolean(profile?.callbackPhoneE164),
    callbackMasked: maskCallback(profile?.callbackPhoneE164),
    preferredCallMode: profile?.preferredCallMode ?? null,
  };
}

/**
 * One-time claim of a pending membership invite and, if no profile exists yet,
 * a one-time import of VOICE_OPERATOR_CALLBACKS for this login. Call routing
 * after this reads the user id, never the email.
 */
export async function provisionUserAccess(user: { id: string; email: string; name?: string; emailVerified?: boolean }) {
  const db = await getDb();
  const email = user.email.trim().toLowerCase();
  const raw = getEnv().VOICE_OPERATOR_CALLBACKS[email];
  const callback = raw ? normalizeToE164(raw) : null;
  // Claim and provision atomically. Claimed invites are never re-applied, so
  // a removed membership stays removed. Revoked and expired invites are
  // never claimed. Email-keyed auto-claim also requires a verified email
  // where the provider reports verification (Better Auth password
  // sign-up is unverified): an unverified account that squats an invited
  // address gains no membership. Token-claimed invites are unaffected.
  // Fast path: this runs on (nearly) every authenticated request, so
  // avoid the write CTE when there is nothing to claim or import.
  // One read-only round trip: a live pending invite for this email,
  // or a configured callback number with no operator profile yet.
  const probe = await db.execute(sql`
    SELECT
      EXISTS (
        SELECT 1 FROM business_membership_invites
        WHERE email = ${email} AND claimed_user_id IS NULL AND revoked_at IS NULL
          AND (expires_at IS NULL OR expires_at > now())
      ) AS pending_invite,
      EXISTS (
        SELECT 1 FROM operator_voice_profiles WHERE user_id = ${user.id}
      ) AS has_profile,
      EXISTS (
        SELECT 1 FROM "user" WHERE id = ${user.id}
      ) AS has_auth_user,
      (SELECT email_verified FROM "user" WHERE id = ${user.id} LIMIT 1) AS auth_email_verified
  `);
  const probeRows = (Array.isArray(probe) ? probe : (probe as { rows?: unknown[] }).rows ?? []) as Array<Record<string, unknown>>;
  const pendingInvite = probeRows[0]?.pending_invite === true;
  const hasProfile = probeRows[0]?.has_profile === true;
  const hasAuthUser = probeRows[0]?.has_auth_user === true;
  const allowAutoClaim =
    user.emailVerified === true
      ? true
      : user.emailVerified === false
        ? false
        : probeRows[0]?.auth_email_verified !== false;
  if (!hasAuthUser) {
    // Mirror the signed-in identity into the local user table once, so
    // member directories can resolve real names/emails. Better Auth
    // rows already exist (untouched); Neon Auth identities live only
    // in Neon until their owner next signs in (this request). The
    // session name falls back to the email local-part upstream, so the
    // mirror always carries a human-readable label — never an ID.
    const now = new Date();
    await db.insert(authUsers).values({
      id: user.id,
      email,
      name: user.name?.trim() || email.split("@")[0] || email,
      emailVerified: user.emailVerified === true,
      createdAt: now,
      updatedAt: now,
    }).onConflictDoNothing();
  }
  if ((!allowAutoClaim || !pendingInvite) && (!callback || hasProfile)) return;
  await db.execute(sql`
    WITH claimed AS (
      UPDATE business_membership_invites SET claimed_user_id = ${user.id}, claimed_at = now()
      WHERE email = ${email} AND claimed_user_id IS NULL
        AND revoked_at IS NULL
        AND (expires_at IS NULL OR expires_at > now())
        AND ${allowAutoClaim}
      RETURNING business_id, role
    ), memberships AS (
      INSERT INTO business_memberships (id, business_id, user_id, role, status, created_at, updated_at)
      SELECT gen_random_uuid(), business_id, ${user.id}, role, 'active', now(), now() FROM claimed
      ON CONFLICT (business_id, user_id) DO NOTHING
    )
    INSERT INTO operator_voice_profiles (user_id, callback_phone_e164, cellular_calling_enabled, created_at, updated_at)
    SELECT ${user.id}, ${callback}::text, true, now(), now()
    WHERE ${callback}::text IS NOT NULL
      AND NOT EXISTS (SELECT 1 FROM operator_voice_profiles WHERE user_id = ${user.id})
    ON CONFLICT (user_id) DO NOTHING
  `);
}

export async function requireOperatorCallback(userId: string) {
  const profile = await getOperatorVoiceProfile(userId);
  if (!profile?.callbackPhoneE164 || !profile.cellularCallingEnabled) {
    throw httpError(409, "CELLULAR_NOT_CONFIGURED", "Cellular calling is not configured for this user.");
  }
  return profile.callbackPhoneE164;
}

/**
 * Ensures the caller is permitted to inspect or modify installation-wide
 * Twilio credentials, kill switches, or onboarding state. Single-workspace
 * installs (or installs with no recorded initializer) allow any workspace
 * owner/admin with configure_telecom. On multi-workspace installs, secondary
 * workspace admins cannot alter shared installation-level telecom config
 * unless they share admin/owner governance on a workspace with the
 * installation owner.
 */
export async function requireInstallationTelecomAdmin(userId: string, access: BusinessAccess): Promise<void> {
  if (!roleHasPermission(access.membership.role, "configure_telecom")) {
    throw httpError(403, "FORBIDDEN_ROLE", "Your role does not allow this action.");
  }
  const db = await getDb();
  const [[state], [bizCount]] = await Promise.all([
    db.select({ initializedByUserId: installationState.initializedByUserId })
      .from(installationState)
      .where(eq(installationState.id, 1))
      .limit(1),
    db.select({ n: count() }).from(businesses),
  ]);
  const ownerId = state?.initializedByUserId;
  if (!ownerId || Number(bizCount?.n ?? 0) <= 1 || userId === ownerId) return;

  const ownerMemberships = await db
    .select({ businessId: businessMemberships.businessId, role: businessMemberships.role })
    .from(businessMemberships)
    .where(and(eq(businessMemberships.userId, ownerId), eq(businessMemberships.status, "active")));
  const ownerAdminBizIds = ownerMemberships
    .filter((m) => roleHasPermission(m.role, "configure_telecom"))
    .map((m) => m.businessId);
  if (ownerAdminBizIds.length === 0) {
    // Ownership-transfer fallback: if the original initializer no longer holds
    // an active configure_telecom membership, govern via the earliest-created
    // workspace so transferring ownership and removing the old account never
    // locks out the new installation owner.
    const [primaryBiz] = await db
      .select({ id: businesses.id })
      .from(businesses)
      .orderBy(asc(businesses.createdAt), asc(businesses.id))
      .limit(1);
    if (!primaryBiz) return;
    const primaryMembers = await db
      .select({ userId: businessMemberships.userId, role: businessMemberships.role })
      .from(businessMemberships)
      .where(and(eq(businessMemberships.businessId, primaryBiz.id), eq(businessMemberships.status, "active")));
    const primaryAdmins = primaryMembers.filter((m) => roleHasPermission(m.role, "configure_telecom"));
    if (primaryAdmins.length === 0) return;
    if (!primaryAdmins.some((m) => m.userId === userId)) {
      throw httpError(403, "INSTALLATION_ADMIN_REQUIRED", "Only an installation administrator can change shared Twilio account settings.");
    }
    return;
  }
  const actorShared = await db
    .select({ role: businessMemberships.role })
    .from(businessMemberships)
    .where(and(
      eq(businessMemberships.userId, userId),
      eq(businessMemberships.status, "active"),
      inArray(businessMemberships.businessId, ownerAdminBizIds),
    ));
  if (!actorShared.some((m) => roleHasPermission(m.role, "configure_telecom"))) {
    throw httpError(403, "INSTALLATION_ADMIN_REQUIRED", "Only an installation administrator can change shared Twilio account settings.");
  }
}
