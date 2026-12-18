import { z } from "zod";
import { withBusinessJson } from "@/lib/api/guard";
import { requirePermission } from "@/lib/business/permissions";
import { IMPORT_MAX_CHARS } from "@/lib/campaigns/import";
import { getCampaignOrThrow, importRecipients } from "@/lib/campaigns/service";
import { noStoreJson } from "@/lib/security/origin";

export const dynamic = "force-dynamic";

const schema = z.object({
  csvText: z.string().min(1).max(IMPORT_MAX_CHARS + 1000),
  filename: z.string().max(200).default("import.csv"),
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
      return noStoreJson({ error: "Invalid import.", code: "BAD_REQUEST" }, 400);
    }
    const parsed = schema.safeParse(json);
    if (!parsed.success) return noStoreJson({ error: "Invalid import.", code: "BAD_REQUEST" }, 400);
    try {
      const result = await importRecipients({
        campaignId: id,
        csvText: parsed.data.csvText,
        filename: parsed.data.filename,
        actor: { id: user.id, email: user.email },
      });
      return noStoreJson(result);
    } catch (error) {
      const status = (error as { status?: number }).status ?? 500;
      const code = (error as { code?: string }).code;
      return noStoreJson({ error: error instanceof Error ? error.message : "Request failed.", code }, status);
    }
  });
}
