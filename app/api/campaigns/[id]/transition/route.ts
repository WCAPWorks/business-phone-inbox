import { z } from "zod";
import { withBusinessJson } from "@/lib/api/guard";
import { requirePermission } from "@/lib/business/permissions";
import { cancelCampaign, failCampaign, pauseCampaign } from "@/lib/campaigns/sender";
import { confirmCompliance, getCampaignOrThrow, transitionCampaign } from "@/lib/campaigns/service";
import { noStoreJson } from "@/lib/security/origin";

export const dynamic = "force-dynamic";

const schema = z.object({
  action: z.enum(["submit", "back", "approve", "invalidate", "comply", "pause", "cancel", "fail"]),
  confirmed: z.boolean().optional(),
});

export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  return withBusinessJson(request, async (user, access) => {
    const { id } = await context.params;
    await getCampaignOrThrow(id, access.business.id);
    let json: unknown;
    try {
      json = await request.json();
    } catch {
      return noStoreJson({ error: "Invalid action.", code: "BAD_REQUEST" }, 400);
    }
    const parsed = schema.safeParse(json);
    if (!parsed.success) return noStoreJson({ error: "Invalid action.", code: "BAD_REQUEST" }, 400);
    // Approval is the separation-of-duties step: it needs approve_campaigns.
    // Every other transition is campaign management.
    if (parsed.data.action === "approve" || parsed.data.action === "invalidate") {
      requirePermission(access, "approve_campaigns");
    } else {
      requirePermission(access, "manage_campaigns");
    }
    try {
      const actor = { id: user.id, email: user.email };
      let campaign;
      switch (parsed.data.action) {
        case "submit":
        case "back":
        case "approve":
        case "invalidate":
          campaign = await transitionCampaign(id, parsed.data.action, actor);
          break;
        case "comply":
          campaign = await confirmCompliance(id, actor, parsed.data.confirmed === true);
          break;
        case "pause":
          campaign = await pauseCampaign(id, actor);
          break;
        case "cancel":
          campaign = await cancelCampaign(id, actor);
          break;
        case "fail":
          campaign = await failCampaign(id, actor);
          break;
      }
      return noStoreJson({ campaign });
    } catch (error) {
      const status = (error as { status?: number }).status ?? 500;
      const code = (error as { code?: string }).code;
      return noStoreJson({ error: error instanceof Error ? error.message : "Request failed.", code }, status);
    }
  });
}
