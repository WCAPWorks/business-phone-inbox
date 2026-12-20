import { withMobileUser } from "@/lib/api/mobile-guard";
import { listMemberships, provisionUserAccess } from "@/lib/business/access";
import { roleHasPermission } from "@/lib/business/permissions";
import { noStoreJson } from "@/lib/security/origin";
import { mintPreflightToken } from "@/lib/voice/preflight";

export const dynamic = "force-dynamic";
export async function POST(request: Request) {
  return withMobileUser(request, async (user) => {
    await provisionUserAccess(user);
    const memberships = await listMemberships(user.id);
    if (!memberships.length) {
      return noStoreJson({ error: "You do not have access to any business workspace.", code: "NOT_A_MEMBER" }, 403);
    }
    if (!memberships.some((m) => roleHasPermission(m.role, "make_calls"))) {
      return noStoreJson({ error: "Your role does not allow this action.", code: "FORBIDDEN_ROLE" }, 403);
    }
    const result = await mintPreflightToken(user);
    return noStoreJson(result, result.ok ? 200 : result.status);
  });
}
