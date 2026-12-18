import { z } from "zod";
import { withUserJson } from "@/lib/api/guard";
import { deletePushSubscription } from "@/lib/push/notify";
import { noStoreJson } from "@/lib/security/origin";

export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  return withUserJson(request, async (user) => {
    const json = await request.json();
    const parsed = z.object({ endpoint: z.string().url() }).safeParse(json);
    if (!parsed.success) return noStoreJson({ error: "Invalid subscription." }, 400);
    await deletePushSubscription(parsed.data.endpoint, user.id);
    // Always ok: unsubscribe is idempotent and must not reveal whether an
    // endpoint exists or who owns it.
    return noStoreJson({ ok: true });
  });
}
