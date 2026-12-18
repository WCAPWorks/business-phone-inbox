import { randomBytes } from "node:crypto";
import { and, desc, eq, isNull, sql } from "drizzle-orm";
import { businessMembershipInvites, businessMemberships } from "@/db/schema";
import { BusinessError } from "@/lib/business/access";
import { getDb } from "@/lib/db";
import { newId, sha256Hex } from "@/lib/crypto";
import { normalizeRole, ASSIGNABLE_ROLES, type AssignableRole } from "@/lib/business/permissions";

function httpError(status: number, code: string, message: string) {
  return new BusinessError(status, code, message);
}

export function newInviteToken(): string {
  return randomBytes(32).toString("base64url");
}

export type CreatedInvite = {
  id: string;
  email: string;
  role: string;
  expiresAt: string | null;
  /** Returned exactly once. Store only the hash; never log the token. */
  token: string;
  invitePath: string;
};

/**
 * Create a single-use invitation. Two shapes share one table:
 * - email-bound invite (email set): claimed automatically when that exact
 *   account signs in, plus by token link;
 * - link-only invite (email ""): claimed only by whoever presents the token.
 * Tokens are high-entropy, stored hashed, expire, and can be revoked.
 */
export async function createInviteLink(input: {
  businessId: string;
  email?: string | null;
  role: AssignableRole;
  expiresInDays?: number;
}): Promise<CreatedInvite> {
  if (!ASSIGNABLE_ROLES.includes(input.role)) {
    throw httpError(400, "BAD_ROLE", "Choose a valid role for this invitation.");
  }
  const email = (input.email ?? "").trim().toLowerCase();
  if (email && email.length > 254) throw httpError(400, "BAD_EMAIL", "That email address is too long.");
  const days = Math.min(30, Math.max(1, Math.floor(input.expiresInDays ?? 7)));
  const token = newInviteToken();
  const expiresAt = new Date(Date.now() + days * 24 * 60 * 60 * 1000);
  const db = await getDb();
  const id = newId();
  // The (business_id, email) unique index allows one row per email. Link-only
  // invites get a per-row sentinel that can never match a real account email;
  // only the token can claim them.
  const rowEmail = email || `link-${id.slice(0, 8)}@invite.invalid`;
  const now = new Date();
  const inserted = await db.insert(businessMembershipInvites).values({
    id,
    businessId: input.businessId,
    email: rowEmail,
    role: input.role,
    tokenHash: sha256Hex(token),
    expiresAt,
    createdAt: now,
  }).onConflictDoNothing().returning({ id: businessMembershipInvites.id });
  if (!inserted[0]) {
    // Same email already has a pending invite in this workspace. Revoke any
    // stale unclaimed row for that email, then retry once with a fresh token.
    await db.update(businessMembershipInvites)
      .set({ revokedAt: now })
      .where(and(
        eq(businessMembershipInvites.businessId, input.businessId),
        eq(businessMembershipInvites.email, email),
        isNull(businessMembershipInvites.claimedAt),
      ));
    const retried = await db.insert(businessMembershipInvites).values({
      id: newId(),
      businessId: input.businessId,
      email: rowEmail,
      role: input.role,
      tokenHash: sha256Hex(token),
      expiresAt,
      createdAt: now,
    }).returning({ id: businessMembershipInvites.id });
    if (!retried[0]) throw httpError(409, "INVITE_CONFLICT", "An invitation already exists for this address.");
    return { id: retried[0].id, email: rowEmail, role: input.role, expiresAt: expiresAt.toISOString(), token, invitePath: `/invite?t=${token}` };
  }
  return { id, email: rowEmail, role: input.role, expiresAt: expiresAt.toISOString(), token, invitePath: `/invite?t=${token}` };
}

export async function listInvites(businessId: string) {
  const db = await getDb();
  const rows = await db.select({
    id: businessMembershipInvites.id,
    email: businessMembershipInvites.email,
    role: businessMembershipInvites.role,
    claimedAt: businessMembershipInvites.claimedAt,
    expiresAt: businessMembershipInvites.expiresAt,
    revokedAt: businessMembershipInvites.revokedAt,
    createdAt: businessMembershipInvites.createdAt,
  }).from(businessMembershipInvites)
    .where(eq(businessMembershipInvites.businessId, businessId))
    .orderBy(desc(businessMembershipInvites.createdAt))
    .limit(100);
  return rows.map((row) => ({
    ...row,
    email: row.email.endsWith("@invite.invalid") ? "" : row.email,
    claimedAt: row.claimedAt?.toISOString() ?? null,
    expiresAt: row.expiresAt?.toISOString() ?? null,
    revokedAt: row.revokedAt?.toISOString() ?? null,
    createdAt: row.createdAt.toISOString(),
  }));
}

export async function revokeInvite(input: { businessId: string; inviteId: string }) {
  const db = await getDb();
  const updated = await db.update(businessMembershipInvites)
    .set({ revokedAt: new Date() })
    .where(and(
      eq(businessMembershipInvites.id, input.inviteId),
      eq(businessMembershipInvites.businessId, input.businessId),
      isNull(businessMembershipInvites.claimedAt),
    ))
    .returning({ id: businessMembershipInvites.id });
  if (!updated[0]) throw httpError(404, "INVITE_NOT_FOUND", "That invitation is no longer pending.");
  return { ok: true as const };
}

/**
 * Claim an invitation by presented token. Atomic: the invite row flips to
 * claimed only once (conditional UPDATE returning), then membership is
 * inserted. Expired, revoked, or already-claimed tokens fail closed.
 */
export async function claimInviteByToken(input: {
  token: string;
  user: { id: string; email: string; emailVerified?: boolean };
}) {
  const tokenHash = sha256Hex(input.token);
  const db = await getDb();
  const now = new Date();
  // Email-bound invites are bound to the invited mailbox: the claimant's
  // signed-in email must match the invited address. The token itself is
  // the second factor — possession of the single-use link (delivered by
  // the inviter over a private channel) plus a matching signed-in email
  // is what ordinary installs without an email service can offer, so
  // token claims do NOT additionally require provider email verification.
  // (The no-token auto-claim in provisionUserAccess remains verified-only,
  // which is what stops bare sign-up squatting.) Link-only invites
  // (sentinel "@invite.invalid" address) are pure capability tokens and
  // claim by possession alone. The conditional UPDATE below remains the
  // atomic claim; this pre-check only reads the immutable invite email.
  const [pending] = await db
    .select({
      email: businessMembershipInvites.email,
      claimedAt: businessMembershipInvites.claimedAt,
      revokedAt: businessMembershipInvites.revokedAt,
      expiresAt: businessMembershipInvites.expiresAt,
    })
    .from(businessMembershipInvites)
    .where(eq(businessMembershipInvites.tokenHash, tokenHash))
    .limit(1);
  const isLive =
    pending &&
    !pending.claimedAt &&
    !pending.revokedAt &&
    (!pending.expiresAt || pending.expiresAt > now);
  if (isLive && pending && !pending.email.endsWith("@invite.invalid")) {
    const claimantEmail = input.user.email.trim().toLowerCase();
    if (pending.email.toLowerCase() !== claimantEmail) {
      throw httpError(403, "BAD_INVITE_EMAIL", "This invitation was issued for a different email address.");
    }
  }
  const claimed = await db.update(businessMembershipInvites)
    .set({ claimedUserId: input.user.id, claimedAt: now })
    .where(and(
      eq(businessMembershipInvites.tokenHash, tokenHash),
      isNull(businessMembershipInvites.claimedAt),
      isNull(businessMembershipInvites.revokedAt),
      sql`(${businessMembershipInvites.expiresAt} IS NULL OR ${businessMembershipInvites.expiresAt} > ${now.toISOString()}::timestamptz)`,
    ))
    .returning({ businessId: businessMembershipInvites.businessId, role: businessMembershipInvites.role, email: businessMembershipInvites.email });
  const invite = claimed[0];
  if (!invite) throw httpError(400, "BAD_INVITE", "This invitation link is invalid, expired, or already used.");
  const role = normalizeRole(invite.role);
  await db.insert(businessMemberships).values({
    id: newId(),
    businessId: invite.businessId,
    userId: input.user.id,
    role,
    status: "active",
    createdAt: now,
    updatedAt: now,
  }).onConflictDoNothing();
  return { businessId: invite.businessId, role };
}
