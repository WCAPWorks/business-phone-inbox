import { z } from "zod";
import { withMobileBusiness } from "@/lib/api/mobile-guard";
import { requirePermission } from "@/lib/business/permissions";
import { noStoreJson } from "@/lib/security/origin";
import { startCellularCall } from "@/lib/voice/cellular";
import { and, eq, isNull } from "drizzle-orm";
import { calls, mobileFallbackClaims } from "@/db/schema";
import { getDb } from "@/lib/db";
import { getCallById } from "@/lib/voice/queries";
import { TERMINAL_VOICE_STATUSES } from "@/lib/voice/types";

export const dynamic = "force-dynamic";
const schema = z.object({ conversationId: z.string().uuid(), clientCallId: z.string().uuid(), failedNativeCallId: z.string().uuid() }).strict();
export async function POST(request: Request) {
  return withMobileBusiness(request, async (user, access) => {
    requirePermission(access, "make_calls");
    const body = schema.safeParse(await request.json().catch(() => null));
    if (!body.success) return noStoreJson({ error: "Invalid call request." }, 400);
    const previous = await getCallById(body.data.failedNativeCallId);
    if (!previous || previous.businessId !== access.business.id || previous.conversationId !== body.data.conversationId || previous.initiatedByUserId !== user.id || previous.mode !== "native") {
      return noStoreJson({ error: "Native call not found." }, 404);
    }
    if (previous.twilioParentSid && !TERMINAL_VOICE_STATUSES.has(previous.status)) {
      return noStoreJson({ error: "Native call may still be active. Wait for it to end before callback." }, 409);
    }
    if (!previous.twilioParentSid && !TERMINAL_VOICE_STATUSES.has(previous.status)) {
      const db = await getDb();
      const [canceled] = await db.update(calls).set({ status: "canceled", endedAt: new Date(), updatedAt: new Date() })
        .where(and(eq(calls.id, previous.id), isNull(calls.twilioParentSid), eq(calls.status, previous.status))).returning({ id: calls.id });
      if (!canceled) return noStoreJson({ error: "Native call state changed. Check calls before callback." }, 409);
    }
    const db = await getDb();
    const [fallbackClaim] = await db.insert(mobileFallbackClaims).values({
      nativeCallId: previous.id, cellularClientCallId: body.data.clientCallId, userId: user.id, createdAt: new Date(),
    }).onConflictDoNothing().returning({ nativeCallId: mobileFallbackClaims.nativeCallId });
    if (!fallbackClaim) return noStoreJson({ error: "A cellular fallback was already requested for this native call." }, 409);
    const result = await startCellularCall({ user, businessId: access.business.id, conversationId: body.data.conversationId, clientCallId: body.data.clientCallId });
    return noStoreJson(result, result.ok ? 200 : result.status);
  });
}
