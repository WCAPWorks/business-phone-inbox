import { withBusinessJson } from "@/lib/api/guard";
import { requirePermission } from "@/lib/business/permissions";
import { noStoreJson } from "@/lib/security/origin";
import { getVoicemail, markVoicemailListened } from "@/lib/voice/voicemail";

export const dynamic = "force-dynamic";

export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  return withBusinessJson(request, async (user, access) => {
    requirePermission(access, "view_conversations");
    const { id } = await context.params;
    const voicemail = await getVoicemail(access.business.id, id);
    if (!voicemail) return noStoreJson({ error: "Voicemail not found.", code: "NOT_FOUND" }, 404);
    await markVoicemailListened(access.business.id, id, user.id);
    return noStoreJson({ ok: true });
  });
}
