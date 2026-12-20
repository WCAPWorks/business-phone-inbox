import { withMobileBusiness } from "@/lib/api/mobile-guard";
import { requirePermission } from "@/lib/business/permissions";
import { listRecentCalls } from "@/lib/voice/queries";
import { noStoreJson } from "@/lib/security/origin";

export const dynamic = "force-dynamic";
export async function GET(request: Request) {
  return withMobileBusiness(request, async (_user, access) => {
    requirePermission(access, "view_conversations");
    return noStoreJson({ calls: await listRecentCalls(access.business.id, 50) });
  });
}
