import { z } from "zod";
import { withBusinessJson } from "@/lib/api/guard";
import { requirePermission } from "@/lib/business/permissions";
import { deleteContact, updateContact } from "@/lib/contacts/service";
import { noStoreJson } from "@/lib/security/origin";

export const dynamic = "force-dynamic";

const patchSchema = z.object({
  displayName: z.string().max(120).nullable().optional(),
  email: z.string().email().max(254).nullable().optional(),
  company: z.string().max(120).nullable().optional(),
  tags: z.array(z.string().max(40)).max(20).optional(),
  notes: z.string().max(4000).nullable().optional(),
});

export async function PATCH(request: Request, context: { params: Promise<{ id: string }> }) {
  return withBusinessJson(request, async (user, access) => {
    requirePermission(access, "manage_contacts");
    const { id } = await context.params;
    let json: unknown;
    try {
      json = await request.json();
    } catch {
      return noStoreJson({ error: "Invalid contact.", code: "BAD_REQUEST" }, 400);
    }
    const parsed = patchSchema.safeParse(json);
    if (!parsed.success) return noStoreJson({ error: "Invalid contact details.", code: "BAD_REQUEST" }, 400);
    const contact = await updateContact({ businessId: access.business.id, contactId: id, actorUserId: user.id, ...parsed.data });
    return noStoreJson({ contact });
  });
}

export async function DELETE(request: Request, context: { params: Promise<{ id: string }> }) {
  return withBusinessJson(request, async (user, access) => {
    requirePermission(access, "manage_contacts");
    const { id } = await context.params;
    return noStoreJson(await deleteContact({ businessId: access.business.id, contactId: id, actorUserId: user.id }));
  });
}
