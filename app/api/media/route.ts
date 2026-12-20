import { and, count, eq, gt } from "drizzle-orm";
import { z } from "zod";
import { attachments, conversations } from "@/db/schema";
import { withBusinessJson } from "@/lib/api/guard";
import { requirePermission } from "@/lib/business/permissions";
import { getDb } from "@/lib/db";
import { newId } from "@/lib/crypto";
import { pruneAbandonedAttachments } from "@/lib/media/server";
import { imageType, MAX_IMAGE_BYTES, readLimited } from "@/lib/media/validation";
import { noStoreJson } from "@/lib/security/origin";

export async function POST(request: Request) {
  return withBusinessJson(request, async (user, access) => {
    requirePermission(access, "send_messages");
    const bytes = await readLimited(request.body, 1_400_000);
    let json: unknown;
    try { json = JSON.parse(bytes.toString("utf8")); } catch { return noStoreJson({ error: "Invalid upload." }, 400); }
    const parsed = z.object({ conversationId: z.string().uuid(), data: z.string().max(1_333_336) }).safeParse(json);
    if (!parsed.success || !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(parsed.data.data)) return noStoreJson({ error: "Invalid upload." }, 400);
    const data = Buffer.from(parsed.data.data, "base64");
    const contentType = imageType(data);
    if (!contentType || data.length > MAX_IMAGE_BYTES) return noStoreJson({ error: "Choose a JPEG, PNG, or GIF up to 1 MB." }, 400);
    const db = await getDb();
    const [conversation] = await db
      .select({ id: conversations.id })
      .from(conversations)
      .where(and(eq(conversations.id, parsed.data.conversationId), eq(conversations.businessId, access.business.id)))
      .limit(1);
    if (!conversation) return noStoreJson({ error: "Conversation not found." }, 404);
    const [recent] = await db.select({ total: count() }).from(attachments).where(and(eq(attachments.userId, user.id), gt(attachments.createdAt, new Date(Date.now() - 3600_000))));
    if (recent.total >= 60) return noStoreJson({ error: "Hourly image upload limit reached." }, 429);
    await pruneAbandonedAttachments(user.id);
    const id = newId();
    await db.insert(attachments).values({
      id,
      businessId: access.business.id,
      conversationId: conversation.id,
      userId: user.id,
      contentType,
      data: data.toString("base64"),
      createdAt: new Date(),
    });
    return noStoreJson({ id, contentType });
  });
}
