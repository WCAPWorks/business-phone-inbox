import { withUserJson } from "@/lib/api/guard";
import { listMemberships } from "@/lib/business/access";
import { noStoreJson } from "@/lib/security/origin";
import { mintPreflightToken } from "@/lib/voice/preflight";

export const dynamic = "force-dynamic";

/**
 * Mint a short-lived token for an operator-run network/device self-test
 * (`Device.runPreflight()`). Creates no call row and dials nothing.
 */
export async function POST(request: Request) {
  return withUserJson(request, async (user) => {
    // Preflight holds a paid test leg: require an active workspace
    // membership somewhere, not merely an allowlisted account.
    const memberships = await listMemberships(user.id);
    if (!memberships.length) {
      return noStoreJson({ error: "You do not have access to any business workspace.", code: "NOT_A_MEMBER" }, 403);
    }
    const result = await mintPreflightToken(user);
    if (!result.ok) {
      return noStoreJson(result, result.status);
    }
    return noStoreJson(result);
  });
}
