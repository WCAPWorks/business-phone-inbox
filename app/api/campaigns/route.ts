import { z } from "zod";
import { withBusinessJson } from "@/lib/api/guard";
import { requirePermission } from "@/lib/business/permissions";
import { createCampaign, listCampaigns } from "@/lib/campaigns/service";
import { noStoreJson } from "@/lib/security/origin";

export const dynamic = "force-dynamic";

const createSchema = z.object({
  name: z.string().min(1).max(120),
  brand: z.string().max(80).optional(),
  bookingUrl: z.string().max(200).optional(),
  offerExpiryDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  timezone: z.string().max(64).optional(),
});

export async function GET(request: Request) {
  return withBusinessJson(request, async (_user, access) => {
    requirePermission(access, "manage_campaigns");
    return noStoreJson({ items: await listCampaigns(access.business.id) });
  });
}

export async function POST(request: Request) {
  return withBusinessJson(request, async (user, access) => {
    requirePermission(access, "manage_campaigns");
    let json: unknown;
    try {
      json = await request.json();
    } catch {
      return noStoreJson({ error: "Invalid campaign.", code: "BAD_REQUEST" }, 400);
    }
    const parsed = createSchema.safeParse(json);
    if (!parsed.success) return noStoreJson({ error: "Invalid campaign.", code: "BAD_REQUEST" }, 400);
    try {
      const campaign = await createCampaign({
        ...parsed.data,
        businessId: access.business.id,
        actor: { id: user.id, email: user.email },
      });
      return noStoreJson({ campaign });
    } catch (error) {
      const status = (error as { status?: number }).status ?? 500;
      const code = (error as { code?: string }).code;
      return noStoreJson({ error: error instanceof Error ? error.message : "Request failed.", code }, status);
    }
  });
}
