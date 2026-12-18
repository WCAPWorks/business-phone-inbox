import { withBusinessJson } from "@/lib/api/guard";
import { requirePermission } from "@/lib/business/permissions";
import { z } from "zod";
import { cancelScheduledMessage, updateScheduledMessage } from "@/lib/jobs/scheduled";
import { noStoreJson } from "@/lib/security/origin";

export const dynamic = "force-dynamic";

export async function DELETE(request: Request, context: { params: Promise<{ id: string }> }) {
  return withBusinessJson(request, async (user, access) => {
    requirePermission(access, "schedule_messages");
    const { id } = await context.params;
    return noStoreJson(await cancelScheduledMessage({ businessId: access.business.id, id, userId: user.id }));
  });
}

const patchSchema = z.object({
  body: z.string().max(1600),
  scheduledFor: z.string().datetime(),
});

export async function PATCH(request: Request, context: { params: Promise<{ id: string }> }) {
  return withBusinessJson(request, async (user, access) => {
    requirePermission(access, "schedule_messages");
    const { id } = await context.params;
    let json: unknown;
    try {
      json = await request.json();
    } catch {
      return noStoreJson({ error: "Invalid scheduled message.", code: "BAD_REQUEST" }, 400);
    }
    const parsed = patchSchema.safeParse(json);
    if (!parsed.success) return noStoreJson({ error: "Invalid scheduled message.", code: "BAD_REQUEST" }, 400);
    try {
      const row = await updateScheduledMessage({
        businessId: access.business.id,
        id,
        body: parsed.data.body,
        scheduledFor: new Date(parsed.data.scheduledFor),
        editorUserId: user.id,
      });
      return noStoreJson({ scheduled: row });
    } catch (error) {
      const status = (error as { status?: number }).status ?? 500;
      const code = (error as { code?: string }).code;
      return noStoreJson({ error: error instanceof Error ? error.message : "Request failed.", code }, status);
    }
  });
}
