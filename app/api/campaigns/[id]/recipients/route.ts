import { z } from "zod";
import { withBusinessJson } from "@/lib/api/guard";
import { requirePermission } from "@/lib/business/permissions";
import { reconcileRecipient, resolveRecipient, sweepStaleClaims } from "@/lib/campaigns/sender";
import { getCampaignOrThrow, listRecipients } from "@/lib/campaigns/service";
import { noStoreJson } from "@/lib/security/origin";

export const dynamic = "force-dynamic";

export async function GET(request: Request, context: { params: Promise<{ id: string }> }) {
  return withBusinessJson(request, async (_user, access) => {
    requirePermission(access, "manage_campaigns");
    const { id } = await context.params;
    await getCampaignOrThrow(id, access.business.id);
    const url = new URL(request.url);
    try {
      const result = await listRecipients({
        campaignId: id,
        eligibility: url.searchParams.get("eligibility") || undefined,
        cohort: url.searchParams.get("cohort") || undefined,
        sendStatus: url.searchParams.get("sendStatus") || undefined,
        search: url.searchParams.get("q") || undefined,
        page: Number(url.searchParams.get("page") ?? "1"),
        pageSize: Number(url.searchParams.get("pageSize") ?? "100"),
      });
      return noStoreJson(result);
    } catch (error) {
      const status = (error as { status?: number }).status ?? 500;
      return noStoreJson({ error: error instanceof Error ? error.message : "Request failed." }, status);
    }
  });
}

const actionSchema = z.object({
  action: z.enum(["reconcile", "resolve", "sweep"]),
  recipientId: z.string().uuid().optional(),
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
      return noStoreJson({ error: "Invalid request.", code: "BAD_REQUEST" }, 400);
    }
    const parsed = actionSchema.safeParse(json);
    if (!parsed.success) return noStoreJson({ error: "Invalid request.", code: "BAD_REQUEST" }, 400);
    try {
      const actor = { id: user.id, email: user.email };
      if (parsed.data.action === "sweep") {
        return noStoreJson({ swept: await sweepStaleClaims(id) });
      }
      if (!parsed.data.recipientId) return noStoreJson({ error: "Recipient required." }, 400);
      if (parsed.data.action === "reconcile") {
        return noStoreJson(await reconcileRecipient({ campaignId: id, recipientId: parsed.data.recipientId, actor }));
      }
      return noStoreJson(await resolveRecipient({ campaignId: id, recipientId: parsed.data.recipientId, actor }));
    } catch (error) {
      const status = (error as { status?: number }).status ?? 500;
      const code = (error as { code?: string }).code;
      return noStoreJson({ error: error instanceof Error ? error.message : "Request failed.", code }, status);
    }
  });
}
