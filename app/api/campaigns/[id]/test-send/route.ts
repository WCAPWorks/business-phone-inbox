import { z } from "zod";
import { withBusinessJson } from "@/lib/api/guard";
import { requirePermission } from "@/lib/business/permissions";
import { getCampaignOrThrow, testSendCampaign } from "@/lib/campaigns/service";
import { noStoreJson } from "@/lib/security/origin";

export const dynamic = "force-dynamic";

const schema = z.object({
  to: z.string().min(5).max(32),
  firstName: z.string().max(80).optional(),
  templateKey: z.enum(["recent_clients", "past_clients"]).optional(),
});

export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  return withBusinessJson(request, async (user, access) => {
    requirePermission(access, "manage_campaigns");
    const { id } = await context.params;
    await getCampaignOrThrow(id, access.business.id);
    let json: unknown;
    try {
      json = await request.json();
    } catch {
      return noStoreJson({ error: "Invalid test send.", code: "BAD_REQUEST" }, 400);
    }
    const parsed = schema.safeParse(json);
    if (!parsed.success) return noStoreJson({ error: "Invalid test send.", code: "BAD_REQUEST" }, 400);
    try {
      const result = await testSendCampaign({
        campaignId: id,
        to: parsed.data.to,
        firstName: parsed.data.firstName,
        templateKey: parsed.data.templateKey,
        actor: { id: user.id, email: user.email, name: user.name },
      });
      return noStoreJson(result);
    } catch (error) {
      const status = (error as { status?: number }).status ?? 500;
      const code = (error as { code?: string }).code;
      return noStoreJson({ error: error instanceof Error ? error.message : "Request failed.", code }, status);
    }
  });
}
