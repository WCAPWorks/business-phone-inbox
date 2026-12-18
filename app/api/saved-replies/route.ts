import { z } from "zod";
import { withBusinessJson } from "@/lib/api/guard";
import { roleHasPermission } from "@/lib/business/permissions";
import { createSavedReply, deleteSavedReply, listSavedReplies, updateSavedReply } from "@/lib/messages/collaboration";
import { noStoreJson } from "@/lib/security/origin";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  return withBusinessJson(request, async (user, access) => {
    return noStoreJson({ items: await listSavedReplies(access.business.id, user.id) });
  });
}

const bodySchema = z.object({
  title: z.string().min(1).max(80),
  body: z.string().min(1).max(1600),
  shared: z.boolean().optional(),
});

export async function POST(request: Request) {
  return withBusinessJson(request, async (user, access) => {
    let json: unknown;
    try {
      json = await request.json();
    } catch {
      return noStoreJson({ error: "Invalid saved reply.", code: "BAD_REQUEST" }, 400);
    }
    const parsed = bodySchema.safeParse(json);
    if (!parsed.success) return noStoreJson({ error: "Invalid saved reply.", code: "BAD_REQUEST" }, 400);
    const reply = await createSavedReply({
      businessId: access.business.id,
      userId: user.id,
      title: parsed.data.title,
      body: parsed.data.body,
      shared: parsed.data.shared ?? false,
      canManageShared: roleHasPermission(access.membership.role, "manage_team"),
    });
    return noStoreJson({ reply });
  });
}

export async function DELETE(request: Request) {
  return withBusinessJson(request, async (user, access) => {
    const id = new URL(request.url).searchParams.get("id") ?? "";
    if (!id) return noStoreJson({ error: "Missing saved reply id.", code: "BAD_REQUEST" }, 400);
    return noStoreJson(await deleteSavedReply({
      businessId: access.business.id,
      userId: user.id,
      id,
      canManageShared: roleHasPermission(access.membership.role, "manage_team"),
    }));
  });
}

const patchSchema = z.object({
  id: z.string().min(1),
  title: z.string().min(1).max(80),
  body: z.string().min(1).max(1600),
  shared: z.boolean().optional(),
});

export async function PATCH(request: Request) {
  return withBusinessJson(request, async (user, access) => {
    let json: unknown;
    try {
      json = await request.json();
    } catch {
      return noStoreJson({ error: "Invalid saved reply.", code: "BAD_REQUEST" }, 400);
    }
    const parsed = patchSchema.safeParse(json);
    if (!parsed.success) return noStoreJson({ error: "Invalid saved reply.", code: "BAD_REQUEST" }, 400);
    try {
      const reply = await updateSavedReply({
        businessId: access.business.id,
        userId: user.id,
        id: parsed.data.id,
        title: parsed.data.title,
        body: parsed.data.body,
        shared: parsed.data.shared ?? false,
        canManageShared: roleHasPermission(access.membership.role, "manage_team"),
      });
      return noStoreJson({ reply });
    } catch (error) {
      const status = (error as { status?: number }).status ?? 500;
      const code = (error as { code?: string }).code;
      return noStoreJson({ error: error instanceof Error ? error.message : "Request failed.", code }, status);
    }
  });
}
