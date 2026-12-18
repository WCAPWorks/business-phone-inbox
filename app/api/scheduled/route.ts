import { z } from "zod";
import { withBusinessJson } from "@/lib/api/guard";
import { requirePermission } from "@/lib/business/permissions";
import { createScheduledMessage, listScheduledMessages } from "@/lib/jobs/scheduled";
import { noStoreJson } from "@/lib/security/origin";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  return withBusinessJson(request, async (_user, access) => {
    requirePermission(access, "schedule_messages");
    const conversationId = new URL(request.url).searchParams.get("conversationId") ?? undefined;
    const items = await listScheduledMessages(access.business.id, conversationId);
    return noStoreJson({ items });
  });
}

const bodySchema = z.object({
  conversationId: z.string().uuid(),
  body: z.string().max(1600),
  scheduledFor: z.string().min(1).max(64),
  attachmentIds: z.array(z.string().uuid()).max(10).optional(),
});

export async function POST(request: Request) {
  return withBusinessJson(request, async (user, access) => {
    requirePermission(access, "schedule_messages");
    let json: unknown;
    try {
      json = await request.json();
    } catch {
      return noStoreJson({ error: "Invalid scheduled message.", code: "BAD_REQUEST" }, 400);
    }
    const parsed = bodySchema.safeParse(json);
    if (!parsed.success) return noStoreJson({ error: "Invalid scheduled message.", code: "BAD_REQUEST" }, 400);
    const scheduledFor = new Date(parsed.data.scheduledFor);
    const row = await createScheduledMessage({
      user,
      businessId: access.business.id,
      businessSlug: access.business.slug,
      conversationId: parsed.data.conversationId,
      body: parsed.data.body,
      scheduledFor,
      attachmentIds: parsed.data.attachmentIds ?? [],
    });
    return noStoreJson({ id: row.id, scheduledFor: row.scheduledFor.toISOString(), status: row.status });
  });
}
