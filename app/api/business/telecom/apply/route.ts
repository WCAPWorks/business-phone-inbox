import { z } from "zod";
import { withBusinessJson } from "@/lib/api/guard";
import { requirePermission } from "@/lib/business/permissions";
import { requireRecentAdminAuth } from "@/lib/security/admin-reauth";
import { noStoreJson } from "@/lib/security/origin";
import { applyProvisioningPlan } from "@/lib/twilio/provisioning";

export const dynamic = "force-dynamic";

const schema = z.object({
  snapshotId: z.string().uuid(),
  planHash: z.string().regex(/^[0-9a-f]{64}$/),
  confirmed: z.boolean(),
  acknowledgeConflicts: z.array(z.string().max(40)).max(10).optional(),
});

export async function POST(request: Request) {
  return withBusinessJson(request, async (user, access) => {
    requirePermission(access, "configure_telecom");
    await requireRecentAdminAuth(request, user);
    let json: unknown;
    try {
      json = await request.json();
    } catch {
      return noStoreJson({ error: "Invalid request.", code: "BAD_REQUEST" }, 400);
    }
    const parsed = schema.safeParse(json);
    if (!parsed.success) {
      return noStoreJson({ error: "Refresh the setup plan and try again.", code: "BAD_REQUEST" }, 400);
    }
    const result = await applyProvisioningPlan({
      businessId: access.business.id,
      actorUserId: user.id,
      ...parsed.data,
    });
    return noStoreJson(result, result.status === "partial_failure" ? 207 : 200);
  });
}
