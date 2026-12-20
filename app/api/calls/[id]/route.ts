import { withBusinessJson } from "@/lib/api/guard";
import { requirePermission } from "@/lib/business/permissions";
import { noStoreJson } from "@/lib/security/origin";
import { getCallDetailById, getCallStatusById } from "@/lib/voice/queries";

export const dynamic = "force-dynamic";

/**
 * Internal call detail (status polling + diagnostics). Authenticated
 * operators only; never linked from customer-facing surfaces.
 */
export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  return withBusinessJson(request, async (_user, access) => {
    requirePermission(access, "view_conversations");
    const { id } = await params;
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(id)) {
      return noStoreJson({ error: "Call not found.", code: "NOT_FOUND" }, 404);
    }
    const call = new URL(request.url).searchParams.get("statusOnly") === "1"
      ? await getCallStatusById(access.business.id, id)
      : await getCallDetailById(access.business.id, id);
    if (!call) {
      return noStoreJson({ error: "Call not found.", code: "NOT_FOUND" }, 404);
    }
    return noStoreJson({ call });
  });
}
