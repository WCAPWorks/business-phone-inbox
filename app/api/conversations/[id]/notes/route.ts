import { z } from "zod";
import { withBusinessJson } from "@/lib/api/guard";
import { requirePermission } from "@/lib/business/permissions";
import { createConversationNote, deleteConversationNote, listConversationNotes } from "@/lib/messages/collaboration";
import { roleHasPermission } from "@/lib/business/permissions";
import { noStoreJson } from "@/lib/security/origin";

export const dynamic = "force-dynamic";

export async function GET(request: Request, context: { params: Promise<{ id: string }> }) {
  return withBusinessJson(request, async (_user, access) => {
    requirePermission(access, "view_conversations");
    const { id } = await context.params;
    const notes = await listConversationNotes(access.business.id, id);
    return noStoreJson({ notes });
  });
}

const bodySchema = z.object({
  body: z.string().min(1).max(4000),
  mentions: z.array(z.string().max(200)).max(20).optional(),
});

export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  return withBusinessJson(request, async (user, access) => {
    requirePermission(access, "view_conversations");
    const { id } = await context.params;
    let json: unknown;
    try {
      json = await request.json();
    } catch {
      return noStoreJson({ error: "Invalid note.", code: "BAD_REQUEST" }, 400);
    }
    const parsed = bodySchema.safeParse(json);
    if (!parsed.success) return noStoreJson({ error: "Invalid note.", code: "BAD_REQUEST" }, 400);
    const note = await createConversationNote({
      businessId: access.business.id,
      conversationId: id,
      author: { id: user.id, name: user.name },
      body: parsed.data.body,
      mentions: parsed.data.mentions ?? [],
    });
    return noStoreJson({ note });
  });
}

export async function DELETE(request: Request, context: { params: Promise<{ id: string }> }) {
  return withBusinessJson(request, async (user, access) => {
    requirePermission(access, "view_conversations");
    const { id } = await context.params;
    const noteId = new URL(request.url).searchParams.get("noteId") ?? "";
    if (!noteId) return noStoreJson({ error: "Missing note id.", code: "BAD_REQUEST" }, 400);
    try {
      return noStoreJson(await deleteConversationNote({
        businessId: access.business.id,
        conversationId: id,
        id: noteId,
        userId: user.id,
        canManageTeam: roleHasPermission(access.membership.role, "manage_team"),
      }));
    } catch (error) {
      const status = (error as { status?: number }).status ?? 500;
      const code = (error as { code?: string }).code;
      return noStoreJson({ error: error instanceof Error ? error.message : "Request failed.", code }, status);
    }
  });
}
