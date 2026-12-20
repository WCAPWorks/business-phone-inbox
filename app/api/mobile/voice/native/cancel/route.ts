import { and, eq, isNull } from "drizzle-orm";
import { z } from "zod";
import { calls } from "@/db/schema";
import { withMobileBusiness } from "@/lib/api/mobile-guard";
import { requirePermission } from "@/lib/business/permissions";
import { getDb } from "@/lib/db";
import { noStoreJson } from "@/lib/security/origin";

export const dynamic = "force-dynamic";
const schema = z.object({ callId: z.string().uuid(), status: z.enum(["canceled", "failed"]) }).strict();
export async function POST(request: Request) {
  return withMobileBusiness(request, async (user, access) => {
    requirePermission(access, "make_calls");
    const body = schema.safeParse(await request.json().catch(() => null));
    if (!body.success) return noStoreJson({ error: "Invalid call update." }, 400);
    const db = await getDb();
    await db.update(calls).set({ status: body.data.status, endedAt: new Date(), updatedAt: new Date() }).where(and(
      eq(calls.id, body.data.callId), eq(calls.businessId, access.business.id), eq(calls.initiatedByUserId, user.id),
      eq(calls.mode, "native"), eq(calls.status, "initiated"), isNull(calls.twilioParentSid),
    ));
    return noStoreJson({ ok: true });
  });
}
