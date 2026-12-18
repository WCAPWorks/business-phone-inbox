import { withBusinessJson } from "@/lib/api/guard";
import { requirePermission } from "@/lib/business/permissions";
import { noStoreJson } from "@/lib/security/origin";
import { listVoicemails } from "@/lib/voice/voicemail";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  return withBusinessJson(request, async (_user, access) => {
    requirePermission(access, "view_conversations");
    return noStoreJson(await listVoicemails(access.business.id));
  });
}
