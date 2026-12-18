import { cache } from "react";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { getAppSession } from "@/lib/auth/session";
import {
  BusinessError,
  listMemberships,
  provisionUserAccess,
  rememberWorkspace,
  requireBusinessMembership,
  resolveDefaultWorkspace,
  getPrimaryBusinessPhone,
  getOperatorVoiceProfile,
  operatorCallingStatus,
} from "@/lib/business/access";
import { LAST_WORKSPACE_COOKIE } from "@/lib/business/ids";
import { workspacePath } from "@/lib/business/paths";
import { isAllowlistedEmail } from "@/lib/env";

export const requireSession = cache(async function requireSession() {
  const session = await getAppSession();
  if (!session) redirect("/login");
  if (!isAllowlistedEmail(session.user.email)) redirect("/denied");
  await provisionUserAccess(session.user);
  return session.user;
});

export async function redirectToWorkspace(path = "/inbox") {
  const user = await requireSession();
  const jar = await cookies();
  const workspace = await resolveDefaultWorkspace(user.id, jar.get(LAST_WORKSPACE_COOKIE)?.value);
  if (!workspace) redirect("/no-access");
  redirect(workspacePath(workspace.business.slug, path));
}

// React.cache lives only for the current server render: layout/page share work,
// while the next request always rechecks revocations, invites and permissions.
export const loadWorkspace = cache(async function loadWorkspace(slug: string) {
  const user = await requireSession();
  let access;
  try {
    access = await requireBusinessMembership({ userId: user.id, slug });
  } catch (error) {
    if (error instanceof BusinessError && (error.status === 403 || error.status === 404)) {
      const fallback = await resolveDefaultWorkspace(user.id);
      if (!fallback) redirect("/no-access");
      redirect(workspacePath(fallback.business.slug, "/inbox"));
    }
    throw error;
  }
  const [, memberships, phone, profile] = await Promise.all([
    rememberWorkspace(user.id, access.business.id),
    listMemberships(user.id),
    getPrimaryBusinessPhone(access.business.id).catch(() => null),
    getOperatorVoiceProfile(user.id),
  ]);
  const operator = operatorCallingStatus(profile);
  return {
    user,
    access,
    memberships: memberships.map((item) => ({
      slug: item.business.slug,
      name: item.business.name,
      role: item.role,
    })),
    phone,
    operator,
  };
});
