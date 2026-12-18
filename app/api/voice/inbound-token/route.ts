import { withBusinessJson } from "@/lib/api/guard";
import { requirePermission } from "@/lib/business/permissions";
import { noStoreJson } from "@/lib/security/origin";
import { mintInboundVoiceToken } from "@/lib/voice/inbound-token";

export const dynamic = "force-dynamic";

/**
 * Inbound-capable browser voice token. Minted only when the workspace voice
 * mode is "in_app" (enforced in mintInboundVoiceToken); the identity is the
 * caller's own, so only authorized members can ring.
 */
export async function POST(request: Request) {
  return withBusinessJson(request, async (user, access) => {
    requirePermission(access, "receive_calls");
    const result = await mintInboundVoiceToken({ user, businessId: access.business.id });
    return noStoreJson(result);
  });
}
