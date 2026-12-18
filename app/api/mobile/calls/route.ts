import { withMobileBusiness } from "@/lib/api/mobile-guard";
import { listRecentCalls } from "@/lib/voice/queries";
import { noStoreJson } from "@/lib/security/origin";

export const dynamic = "force-dynamic";
export async function GET(request: Request) {
  return withMobileBusiness(request, async (_user, access) => noStoreJson({ calls: await listRecentCalls(access.business.id, 50) }));
}
