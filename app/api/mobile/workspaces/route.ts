import { listMemberships, provisionUserAccess } from "@/lib/business/access";
import { withMobileUser } from "@/lib/api/mobile-guard";
import { noStoreJson } from "@/lib/security/origin";

export const dynamic = "force-dynamic";
export async function GET(request: Request) {
  return withMobileUser(request, async (user) => {
    await provisionUserAccess(user);
    const memberships = await listMemberships(user.id);
    return noStoreJson({ user, workspaces: memberships.map((item) => item.business) });
  });
}
