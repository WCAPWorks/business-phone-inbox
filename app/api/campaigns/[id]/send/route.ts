import { z } from "zod";
import { withBusinessJson } from "@/lib/api/guard";
import { requirePermission } from "@/lib/business/permissions";
import { resumeCampaign, startSending, processBatch } from "@/lib/campaigns/sender";
import { getCampaignOrThrow } from "@/lib/campaigns/service";
import { noStoreJson } from "@/lib/security/origin";

export const dynamic = "force-dynamic";

const schema = z.object({
  action: z.enum(["start", "batch", "resume"]),
  confirmation: z.string().max(40).optional(),
  batchSize: z.coerce.number().int().min(1).max(25).optional(),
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
      return noStoreJson({ error: "Invalid send request.", code: "BAD_REQUEST" }, 400);
    }
    const parsed = schema.safeParse(json);
    if (!parsed.success) return noStoreJson({ error: "Invalid send request.", code: "BAD_REQUEST" }, 400);
    try {
      const actor = { id: user.id, name: user.name, email: user.email };
      if (parsed.data.action === "start") {
        const result = await startSending({
          campaignId: id,
          confirmation: parsed.data.confirmation ?? "",
          actor,
          batchSize: parsed.data.batchSize,
        });
        return noStoreJson(result);
      }
      if (parsed.data.action === "resume") {
        return noStoreJson(await resumeCampaign({ campaignId: id, actor, batchSize: parsed.data.batchSize }));
      }
      return noStoreJson(await processBatch({ campaignId: id, actor, batchSize: parsed.data.batchSize }));
    } catch (error) {
      const status = (error as { status?: number }).status ?? 500;
      const code = (error as { code?: string }).code;
      return noStoreJson({ error: error instanceof Error ? error.message : "Request failed.", code }, status);
    }
  });
}
