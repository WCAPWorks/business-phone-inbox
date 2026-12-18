import { withBusinessJson } from "@/lib/api/guard";
import { requirePermission } from "@/lib/business/permissions";
import { getUsage } from "@/lib/usage/service";
import { noStoreJson } from "@/lib/security/origin";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  return withBusinessJson(request, async (_user, access) => {
    requirePermission(access, "view_usage");
    const days = Number(new URL(request.url).searchParams.get("days") ?? "30");
    return noStoreJson(await getUsage(access.business.id, days));
  });
}
