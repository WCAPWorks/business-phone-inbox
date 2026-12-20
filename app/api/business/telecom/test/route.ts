import { z } from "zod";
import { withBusinessJson } from "@/lib/api/guard";
import { requirePermission } from "@/lib/business/permissions";
import { requireRecentAdminAuth } from "@/lib/security/admin-reauth";
import { noStoreJson } from "@/lib/security/origin";
import { runConnectionTest } from "@/lib/twilio/diagnostics";

export const dynamic = "force-dynamic";

const schema = z.object({
  test: z.enum(["credentials", "webhooks", "synthetic_webhook", "test_sms", "test_voice_check"]),
  destination: z.string().max(32).optional(),
  confirmCharges: z.boolean().optional(),
});

export async function POST(request: Request) {
  return withBusinessJson(request, async (user, access) => {
    requirePermission(access, "configure_telecom");
    let json: unknown;
    try {
      json = await request.json();
    } catch {
      return noStoreJson({ error: "Invalid test request.", code: "BAD_REQUEST" }, 400);
    }
    const parsed = schema.safeParse(json);
    if (!parsed.success) {
      return noStoreJson({ error: "Choose a valid connection test.", code: "BAD_REQUEST" }, 400);
    }
    if (parsed.data.test === "test_sms") {
      await requireRecentAdminAuth(request, user);
    }
    const result = await runConnectionTest({
      businessId: access.business.id,
      businessSlug: access.business.slug,
      user,
      ...parsed.data,
    });
    return noStoreJson(result, result.ok ? 200 : 400);
  });
}
