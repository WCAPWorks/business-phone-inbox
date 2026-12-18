import { z } from "zod";
import { withBusinessJson } from "@/lib/api/guard";
import { createInviteLink, listInvites, revokeInvite } from "@/lib/business/invites";
import { changeMemberRole, listMembers, removeMember, transferOwnership } from "@/lib/business/members";
import { requirePermission, roleHasPermission } from "@/lib/business/permissions";
import { noStoreJson } from "@/lib/security/origin";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  return withBusinessJson(request, async (_user, access) => {
    // Pending invite emails are team-management data: only roles that
    // can manage the team receive them. The member roster stays visible
    // to every active member (names/roles they already work with).
    const canManageTeam = roleHasPermission(access.membership.role, "manage_team");
    const [members, invites] = await Promise.all([
      listMembers(access.business.id),
      canManageTeam ? listInvites(access.business.id) : Promise.resolve([]),
    ]);
    return noStoreJson({ members, invites, business: access.business, role: access.membership.role });
  });
}

const roleSchema = z.enum(["admin", "manager", "member"]);
const bodySchema = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("invite"),
    email: z.string().email().max(254).optional(),
    role: roleSchema,
    expiresInDays: z.number().int().min(1).max(30).optional(),
  }),
  z.object({ action: z.literal("revoke"), inviteId: z.string().uuid() }),
  z.object({ action: z.literal("role"), userId: z.string().min(1).max(200), role: roleSchema }),
  z.object({ action: z.literal("remove"), userId: z.string().min(1).max(200) }),
  z.object({ action: z.literal("transfer"), userId: z.string().min(1).max(200) }),
]);

export async function POST(request: Request) {
  return withBusinessJson(request, async (user, access) => {
    requirePermission(access, "manage_team");
    let json: unknown;
    try {
      json = await request.json();
    } catch {
      return noStoreJson({ error: "Invalid request.", code: "BAD_REQUEST" }, 400);
    }
    const parsed = bodySchema.safeParse(json);
    if (!parsed.success) return noStoreJson({ error: "Invalid request.", code: "BAD_REQUEST" }, 400);
    const body = parsed.data;
    if (body.action === "invite") {
      const invite = await createInviteLink({
        businessId: access.business.id,
        email: body.email ?? null,
        role: body.role,
        expiresInDays: body.expiresInDays,
      });
      return noStoreJson({ ok: true, invite });
    }
    if (body.action === "revoke") {
      return noStoreJson(await revokeInvite({ businessId: access.business.id, inviteId: body.inviteId }));
    }
    if (body.action === "role") {
      return noStoreJson(await changeMemberRole({ businessId: access.business.id, actorUserId: user.id, targetUserId: body.userId, role: body.role }));
    }
    if (body.action === "remove") {
      return noStoreJson(await removeMember({ businessId: access.business.id, actorUserId: user.id, targetUserId: body.userId }));
    }
    // transfer ownership (owner only, enforced in the service)
    return noStoreJson(await transferOwnership({ businessId: access.business.id, actorUserId: user.id, targetUserId: body.userId }));
  });
}
