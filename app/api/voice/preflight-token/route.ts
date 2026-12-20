import { withUserJson } from "@/lib/api/guard";
import { listMemberships, provisionUserAccess } from "@/lib/business/access";
import { roleHasPermission } from "@/lib/business/permissions";
import { noStoreJson } from "@/lib/security/origin";
import { mintPreflightToken } from "@/lib/voice/preflight";

export const dynamic = "force-dynamic";

/**
 * Mint a short-lived token for an operator-run network/device self-test
 * (`Device.runPreflight()`). Creates no call row and dials nothing.
 */
export async function POST(request: Request) {
  return withUserJson(request, async (user) => {
    await provisionUserAccess(user);
    // Preflight holds a paid test leg: require an active workspace
    // membership with calling permission, not merely an allowlisted account.
    const memberships = await listMemberships(user.id);
    if (!memberships.length) {
      return noStoreJson({ error: "You do not have access to any business workspace.", code: "NOT_A_MEMBER" }, 403);
    }
    if (!memberships.some((m) => roleHasPermission(m.role, "make_calls"))) {
      return noStoreJson({ error: "Your role does not allow this action.", code: "FORBIDDEN_ROLE" }, 403);
    }
    const result = await mintPreflightToken(user);
    if (!result.ok) {
      return noStoreJson(result, result.status);
    }
    return noStoreJson(result);
  });
}
