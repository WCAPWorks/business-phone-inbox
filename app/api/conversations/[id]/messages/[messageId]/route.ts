import { withBusinessJson } from "@/lib/api/guard";
import { requirePermission } from "@/lib/business/permissions";
import { deleteMessage } from "@/lib/messages/deletes";
import { noStoreJson } from "@/lib/security/origin";
import { z } from "zod";

export const dynamic = "force-dynamic";

const paramsSchema = z.object({ id: z.string().uuid(), messageId: z.string().uuid() });

export async function DELETE(request: Request, context: { params: Promise<{ id: string; messageId: string }> }) {
  return withBusinessJson(request, async (user, access) => {
    requirePermission(access, "manage_workspace");
    const parsed = paramsSchema.safeParse(await context.params);
    if (!parsed.success) return noStoreJson({ error: "Not found." }, 404);
    await deleteMessage({
      businessId: access.business.id,
      conversationId: parsed.data.id,
      messageId: parsed.data.messageId,
      userId: user.id,
    });
    return noStoreJson({ ok: true });
  });
}
