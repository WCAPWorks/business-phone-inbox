import { NOTICE_VERSION } from "@/lib/notice";
import { and, eq, isNull } from "drizzle-orm";
import { businessMemberships, businessPhoneNumbers, businesses, installationState } from "@/db/schema";
import { BusinessError } from "@/lib/business/access";
import { getDb } from "@/lib/db";
import { getEnv } from "@/lib/env";
import { newId, secretsEqual, sha256Hex } from "@/lib/crypto";
import { normalizeToE164 } from "@/lib/phone";
import { validateAccentColor, DEFAULT_ACCENT_COLOR } from "@/lib/branding";

function httpError(status: number, code: string, message: string) {
  return new BusinessError(status, code, message);
}

export async function getInstallationStatus(): Promise<{ initialized: boolean }> {
  const db = await getDb();
  const [row] = await db.select({ initializedAt: installationState.initializedAt }).from(installationState).where(eq(installationState.id, 1)).limit(1);
  if (row) return { initialized: Boolean(row.initializedAt) };
  // Pre-0012 databases without the state row: any business means initialized.
  const [biz] = await db.select({ id: businesses.id }).from(businesses).limit(1);
  return { initialized: Boolean(biz) };
}

export function slugifyWorkspaceSlug(raw: string): string {
  return raw.trim().toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 48);
}

export type ClaimInput = {
  token: string;
  user: { id: string; email: string; name: string };
  workspaceName: string;
  slug?: string;
  phoneE164?: string | null;
  timeZone?: string;
  accentColor?: string;
};

/**
 * One-time first-administrator claim.
 *
 * Requires: an authenticated session (checked by the route), the
 * OBP_INSTALL_TOKEN secret from server environment (compared in constant
 * time; the raw token is never stored or logged), and an uninitialized
 * installation_state row. The state flip is a single conditional UPDATE, so
 * concurrent claims cannot both win. On losing the race the rows this
 * attempt created are removed on a best-effort basis.
 */
export async function claimInstallation(input: ClaimInput) {
  const env = getEnv();
  if (!env.INSTALL_TOKEN) {
    throw httpError(503, "INSTALL_TOKEN_NOT_CONFIGURED", "This installation has no bootstrap token configured. Set OBP_INSTALL_TOKEN, then restart the app.");
  }
  if (!input.token || !secretsEqual(sha256Hex(input.token), sha256Hex(env.INSTALL_TOKEN))) {
    throw httpError(401, "BAD_INSTALL_TOKEN", "That installation token is not valid.");
  }
  const name = input.workspaceName.trim().slice(0, 80);
  if (!name) throw httpError(400, "BAD_WORKSPACE_NAME", "Give your business a name to continue.");
  const slug = slugifyWorkspaceSlug(input.slug || name);
  if (!/^[a-z0-9][a-z0-9-]{1,47}$/.test(slug)) {
    throw httpError(400, "BAD_WORKSPACE_SLUG", "Choose a short web address using letters, numbers and dashes.");
  }
  const timeZone = (input.timeZone || env.APP_TIME_ZONE || "UTC").trim().slice(0, 64) || "UTC";
  try {
    Intl.DateTimeFormat(undefined, { timeZone });
  } catch {
    throw httpError(400, "BAD_TIME_ZONE", "That time zone is not recognized.");
  }
  const accentColor = input.accentColor !== undefined
    ? validateAccentColor(input.accentColor) ?? (() => { throw httpError(400, "BAD_ACCENT_COLOR", "Choose an accent preset or a hex colour such as #2563eb with enough contrast for white button text."); })()
    : DEFAULT_ACCENT_COLOR;
  let phoneE164: string | null = null;
  if (input.phoneE164) {
    phoneE164 = normalizeToE164(input.phoneE164);
    if (!phoneE164) throw httpError(400, "BAD_PHONE", "Enter the business phone number in international format, for example +1 555 010 0000.");
  }

  const db = await getDb();
  const status = await getInstallationStatus();
  if (status.initialized) {
    throw httpError(409, "ALREADY_INITIALIZED", "This installation is already set up. Sign in with your administrator account.");
  }

  const businessId = newId();
  const now = new Date();
  await db.insert(businesses).values({
    id: businessId,
    name,
    slug,
    timeZone,
    accentColor,
    voiceMode: "disabled",
    createdAt: now,
    updatedAt: now,
  }).onConflictDoNothing().returning({ id: businesses.id }).then((rows) => {
    if (!rows[0]) throw httpError(409, "SLUG_TAKEN", "That web address is already in use. Choose another.");
  });

  let phoneId: string | null = null;
  try {
    if (phoneE164) {
      phoneId = newId();
      const inserted = await db.insert(businessPhoneNumbers).values({
        id: phoneId,
        businessId,
        phoneE164,
        voiceEnabled: false,
        smsEnabled: true,
        isPrimary: true,
        createdAt: now,
        updatedAt: now,
      }).onConflictDoNothing().returning({ id: businessPhoneNumbers.id });
      if (!inserted[0]) throw httpError(409, "PHONE_TAKEN", "That phone number is already connected to a workspace.");
    }
    await db.insert(businessMemberships).values({
      id: newId(),
      businessId,
      userId: input.user.id,
      role: "owner",
      status: "active",
      createdAt: now,
      updatedAt: now,
    }).onConflictDoNothing();
  } catch (error) {
    await cleanupClaimedWorkspace(businessId);
    throw error;
  }

  const claimed = await db.update(installationState)
    .set({
      initializedAt: now,
      noticeVersion: NOTICE_VERSION,
      initializedByUserId: input.user.id,
      onboardingStep: "twilio",
    })
    .where(and(eq(installationState.id, 1), isNull(installationState.initializedAt)))
    .returning({ id: installationState.id });
  // installation_state row is seeded by migration 0012; if a very old
  // database lacks it, create-and-claim in one insert.
  let won = claimed.length > 0;
  if (!won) {
    const inserted = await db.insert(installationState).values({
      id: 1,
      initializedAt: now,
      noticeVersion: NOTICE_VERSION,
      initializedByUserId: input.user.id,
      onboardingStep: "twilio",
      createdAt: now,
    }).onConflictDoNothing().returning({ id: installationState.id });
    won = inserted.length > 0;
  }
  if (!won) {
    await cleanupClaimedWorkspace(businessId);
    throw httpError(409, "ALREADY_INITIALIZED", "This installation is already set up. Sign in with your administrator account.");
  }

  return { businessId, slug, phoneE164 };
}

async function cleanupClaimedWorkspace(businessId: string) {
  try {
    const db = await getDb();
    await db.delete(businessPhoneNumbers).where(eq(businessPhoneNumbers.businessId, businessId));
    await db.delete(businessMemberships).where(eq(businessMemberships.businessId, businessId));
    await db.delete(businesses).where(eq(businesses.id, businessId));
  } catch {
    // Best effort: a leftover empty workspace is visible to its owner only
    // through membership, which was removed first.
  }
}
