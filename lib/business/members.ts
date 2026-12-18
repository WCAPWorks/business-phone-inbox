import { and, count, eq } from "drizzle-orm";
import { authSessions, authUsers, businessMemberships } from "@/db/schema";
import { revokeAllMobileSessions } from "@/lib/auth/mobile";
import { BusinessError } from "@/lib/business/access";
import { getDb } from "@/lib/db";
import { normalizeRole, ASSIGNABLE_ROLES, type AssignableRole } from "@/lib/business/permissions";

function httpError(status: number, code: string, message: string) {
  return new BusinessError(status, code, message);
}

export async function listMembers(businessId: string) {
  const db = await getDb();
  const rows = await db.select({
    id: businessMemberships.id,
    userId: businessMemberships.userId,
    role: businessMemberships.role,
    status: businessMemberships.status,
    createdAt: businessMemberships.createdAt,
    displayName: authUsers.name,
    email: authUsers.email,
  }).from(businessMemberships)
    .leftJoin(authUsers, eq(authUsers.id, businessMemberships.userId))
    .where(eq(businessMemberships.businessId, businessId))
    .orderBy(businessMemberships.createdAt);
  return rows.map((row) => {
    // Test-auth identities (test:email) have no auth profile row; derive a
    // readable label instead of showing the raw internal id.
    const testEmail = row.userId.startsWith("test:") ? row.userId.slice(5) : null;
    return {
      id: row.id,
      userId: row.userId,
      // Never surface a raw user ID as a label: real name, else the
      // mailbox local-part, else a neutral team-member label.
      displayName: row.displayName ?? (testEmail ? testEmail.split("@")[0] : null) ?? row.email?.split("@")[0] ?? "Team member",
      email: row.email ?? testEmail,
      role: row.role,
      normalizedRole: normalizeRole(row.role),
      status: row.status,
      createdAt: row.createdAt.toISOString(),
    };
  });
}

async function countOwners(businessId: string): Promise<number> {
  const db = await getDb();
  const [row] = await db.select({ n: count() }).from(businessMemberships).where(and(
    eq(businessMemberships.businessId, businessId),
    eq(businessMemberships.status, "active"),
    eq(businessMemberships.role, "owner"),
  ));
  return row?.n ?? 0;
}

const ROLE_RANK: Record<string, number> = { owner: 3, admin: 2, manager: 1, member: 0 };

/**
 * Actor/target hierarchy: nobody manages a peer or superior, except
 * that an owner may manage another owner (ownership itself moves only
 * via transferOwnership) and members may always manage themselves
 * (role self-downgrade; removal self-service stays blocked separately).
 * Checked after the last-owner guard so sole-owner errors keep their
 * specific code.
 */
async function assertCanManageMember(businessId: string, actorUserId: string, targetUserId: string, targetRole: string) {
  if (actorUserId === targetUserId) return;
  const actor = await getMembership(businessId, actorUserId);
  if (!actor || actor.status !== "active") {
    throw httpError(403, "FORBIDDEN_ROLE", "Only an active member can manage the team.");
  }
  const actorRank = ROLE_RANK[normalizeRole(actor.role)] ?? 0;
  const targetRank = ROLE_RANK[normalizeRole(targetRole)] ?? 0;
  if (actorRank > targetRank) return;
  if (normalizeRole(actor.role) === "owner" && normalizeRole(targetRole) === "owner") return;
  throw httpError(403, "RANK_TOO_LOW", "You cannot change a member with an equal or higher role than your own.");
}

async function getMembership(businessId: string, userId: string) {
  const db = await getDb();
  const [row] = await db.select().from(businessMemberships).where(and(
    eq(businessMemberships.businessId, businessId),
    eq(businessMemberships.userId, userId),
  )).limit(1);
  return row ?? null;
}

export async function changeMemberRole(input: { businessId: string; actorUserId: string; targetUserId: string; role: AssignableRole }) {
  if (!ASSIGNABLE_ROLES.includes(input.role)) throw httpError(400, "BAD_ROLE", "Choose a valid role.");
  const db = await getDb();
  const target = await getMembership(input.businessId, input.targetUserId);
  if (!target || target.status !== "active") throw httpError(404, "MEMBER_NOT_FOUND", "That person is not an active member.");
  if (normalizeRole(target.role) === "owner" && (await countOwners(input.businessId)) <= 1) {
    throw httpError(409, "LAST_OWNER", "This business must keep at least one owner. Transfer ownership before changing this role.");
  }
  await assertCanManageMember(input.businessId, input.actorUserId, input.targetUserId, target.role);
  await db.update(businessMemberships)
    .set({ role: input.role, updatedAt: new Date() })
    .where(and(eq(businessMemberships.businessId, input.businessId), eq(businessMemberships.userId, input.targetUserId)));
  return { ok: true as const };
}

export async function removeMember(input: { businessId: string; actorUserId: string; targetUserId: string }) {
  if (input.actorUserId === input.targetUserId) {
    throw httpError(400, "CANNOT_REMOVE_SELF", "Use sign-out or transfer ownership instead of removing yourself here.");
  }
  const db = await getDb();
  const target = await getMembership(input.businessId, input.targetUserId);
  if (!target) throw httpError(404, "MEMBER_NOT_FOUND", "That person is not a member of this business.");
  if (normalizeRole(target.role) === "owner" && (await countOwners(input.businessId)) <= 1) {
    throw httpError(409, "LAST_OWNER", "This business must keep at least one owner. Transfer ownership first.");
  }
  await assertCanManageMember(input.businessId, input.actorUserId, input.targetUserId, target.role);
  await db.delete(businessMemberships).where(and(
    eq(businessMemberships.businessId, input.businessId),
    eq(businessMemberships.userId, input.targetUserId),
  ));
  // Removing a member also ends their sessions. Business data is already
  // unreachable (every request re-checks membership), but a live web or
  // 30-day mobile session should not outlive the removal anywhere else.
  // Best-effort: pre-0013 databases have no auth session table yet.
  try {
    await db.delete(authSessions).where(eq(authSessions.userId, input.targetUserId));
  } catch {
    // Neon-only deployments without Better Auth tables: nothing to revoke.
  }
  try {
    await revokeAllMobileSessions(input.targetUserId);
  } catch {
    // Mobile sessions are private-edition only; absent elsewhere.
  }
  return { ok: true as const };
}

/** Owner-only: target becomes owner, actor becomes admin. Keeps >=1 owner. */
export async function transferOwnership(input: { businessId: string; actorUserId: string; targetUserId: string }) {
  if (input.actorUserId === input.targetUserId) {
    throw httpError(400, "BAD_TARGET", "Choose another person to transfer ownership to.");
  }
  const db = await getDb();
  const actor = await getMembership(input.businessId, input.actorUserId);
  if (!actor || normalizeRole(actor.role) !== "owner") {
    throw httpError(403, "NOT_OWNER", "Only the current owner can transfer ownership.");
  }
  const target = await getMembership(input.businessId, input.targetUserId);
  if (!target || target.status !== "active") throw httpError(404, "MEMBER_NOT_FOUND", "That person is not an active member.");
  const now = new Date();
  await db.update(businessMemberships)
    .set({ role: "owner", updatedAt: now })
    .where(and(eq(businessMemberships.businessId, input.businessId), eq(businessMemberships.userId, input.targetUserId)));
  await db.update(businessMemberships)
    .set({ role: "admin", updatedAt: now })
    .where(and(eq(businessMemberships.businessId, input.businessId), eq(businessMemberships.userId, input.actorUserId)));
  return { ok: true as const };
}
