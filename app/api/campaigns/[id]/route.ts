import { withBusinessJson } from "@/lib/api/guard";
import { checkLiveGates, pendingSendCount } from "@/lib/campaigns/sender";
import { z } from "zod";
import { requirePermission } from "@/lib/business/permissions";
import { deleteCampaign, getCampaignOrThrow, latestImport, recipientCounts, updateCampaignDraft } from "@/lib/campaigns/service";
import { getRuntimeTelecomConfig } from "@/lib/twilio/runtime-config";
import { noStoreJson } from "@/lib/security/origin";

export const dynamic = "force-dynamic";

export async function GET(request: Request, context: { params: Promise<{ id: string }> }) {
  return withBusinessJson(request, async (_user, access) => {
    requirePermission(access, "manage_campaigns");
    const { id } = await context.params;
    try {
      const campaign = await getCampaignOrThrow(id, access.business.id);
      const [counts, gates, latest, pending, runtimeConfig] = await Promise.all([
        recipientCounts(id, access.business.id),
        checkLiveGates(id, access.business.id),
        latestImport(id, access.business.id),
        pendingSendCount(id, access.business.id),
        getRuntimeTelecomConfig(),
      ]);
      return noStoreJson({
        campaign,
        counts,
        gates,
        latestImport: latest,
        pendingSendable: pending,
        liveCampaignsEnabled: runtimeConfig.allowLiveSmsCampaigns,
      });
    } catch (error) {
      const status = (error as { status?: number }).status ?? 500;
      return noStoreJson({ error: error instanceof Error ? error.message : "Request failed." }, status);
    }
  });
}

const patchSchema = z.object({
  name: z.string().min(1).max(120).optional(),
  brand: z.string().max(80).optional(),
  bookingUrl: z.string().max(200).nullable().optional(),
  offerExpiryDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional(),
});

export async function PATCH(request: Request, context: { params: Promise<{ id: string }> }) {
  return withBusinessJson(request, async (user, access) => {
    requirePermission(access, "manage_campaigns");
    const { id } = await context.params;
    let json: unknown;
    try { json = await request.json(); } catch { return noStoreJson({ error: "Invalid campaign.", code: "BAD_REQUEST" }, 400); }
    const parsed = patchSchema.safeParse(json);
    if (!parsed.success) return noStoreJson({ error: "Invalid campaign.", code: "BAD_REQUEST" }, 400);
    try {
      const campaign = await updateCampaignDraft({ id, businessId: access.business.id, actor: { id: user.id, email: user.email }, patch: parsed.data });
      return noStoreJson({ campaign });
    } catch (error) {
      const status = (error as { status?: number }).status ?? 500;
      const code = (error as { code?: string }).code;
      return noStoreJson({ error: error instanceof Error ? error.message : "Request failed.", code }, status);
    }
  });
}

export async function DELETE(request: Request, context: { params: Promise<{ id: string }> }) {
  return withBusinessJson(request, async (user, access) => {
    requirePermission(access, "manage_campaigns");
    const { id } = await context.params;
    try {
      return noStoreJson(await deleteCampaign({ id, businessId: access.business.id, actor: { id: user.id, email: user.email } }));
    } catch (error) {
      const status = (error as { status?: number }).status ?? 500;
      const code = (error as { code?: string }).code;
      return noStoreJson({ error: error instanceof Error ? error.message : "Request failed.", code }, status);
    }
  });
}
