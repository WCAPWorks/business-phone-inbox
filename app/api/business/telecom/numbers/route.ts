import { withBusinessJson } from "@/lib/api/guard";
import { requirePermission } from "@/lib/business/permissions";
import { noStoreJson } from "@/lib/security/origin";
import { discoverTwilioNumbers } from "@/lib/twilio/provisioning";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  return withBusinessJson(request, async (_user, access) => {
    requirePermission(access, "configure_telecom");
    const url = new URL(request.url);
    const page = Number.parseInt(url.searchParams.get("page") ?? "1", 10);
    const pageSize = Number.parseInt(url.searchParams.get("pageSize") ?? "25", 10);
    const result = await discoverTwilioNumbers(access.business.id, {
      page: Number.isFinite(page) ? page : 1,
      pageSize: Number.isFinite(pageSize) ? pageSize : 25,
    });
    return noStoreJson(result);
  });
}
