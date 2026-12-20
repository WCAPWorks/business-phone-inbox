import { withMobileBusiness } from "@/lib/api/mobile-guard";
import { requirePermission } from "@/lib/business/permissions";
import { listInbox } from "@/lib/messages/queries";
import { noStoreJson } from "@/lib/security/origin";

export const dynamic = "force-dynamic";
export async function GET(request: Request) {
  return withMobileBusiness(request, async (user, access) => {
    requirePermission(access, "view_conversations");
    const query = new URL(request.url).searchParams.get("q")?.slice(0, 100) ?? "";
    const items = await listInbox({ businessId: access.business.id, userId: user.id, query });
    return noStoreJson({ items: items.slice(0, 100).map(({ id, displayName, phone, phoneDisplay, preview, lastMessageAt }) => ({ id, displayName, phone, phoneDisplay, preview, lastMessageAt })) });
  });
}
