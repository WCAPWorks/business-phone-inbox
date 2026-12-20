import { eq } from "drizzle-orm";
import { z } from "zod";
import { installationState } from "@/db/schema";
import { withBusinessJson } from "@/lib/api/guard";
import { requireInstallationTelecomAdmin } from "@/lib/business/access";
import { requirePermission } from "@/lib/business/permissions";
import { getDb } from "@/lib/db";
import { noStoreJson } from "@/lib/security/origin";
import { getMaskedTelecomSummary } from "@/lib/twilio/runtime-config";

export const dynamic = "force-dynamic";

const patchSchema = z.object({
  step: z.enum(["twilio", "number", "capabilities", "review", "verify", "completed", "skipped"]).nullable(),
  state: z.record(z.string(), z.unknown()).nullable().optional(),
});

export async function GET(request: Request) {
  return withBusinessJson(request, async (_user, access) => {
    requirePermission(access, "configure_telecom");
    const db = await getDb();
    const [[row], summary] = await Promise.all([
      db.select({
        onboardingStep: installationState.onboardingStep,
        onboardingState: installationState.onboardingState,
      }).from(installationState).where(eq(installationState.id, 1)).limit(1),
      getMaskedTelecomSummary(),
    ]);
    return noStoreJson({
      step: row?.onboardingStep ?? null,
      state: row?.onboardingState ?? null,
      summary,
    });
  });
}

export async function PATCH(request: Request) {
  return withBusinessJson(request, async (user, access) => {
    await requireInstallationTelecomAdmin(user.id, access);
    let json: unknown;
    try {
      json = await request.json();
    } catch {
      return noStoreJson({ error: "Invalid request.", code: "BAD_REQUEST" }, 400);
    }
    const parsed = patchSchema.safeParse(json);
    if (!parsed.success) {
      return noStoreJson({ error: "Invalid onboarding state.", code: "BAD_REQUEST" }, 400);
    }
    // Strip any accidental credential-like keys before saving non-secret wizard progress.
    const cleanState: Record<string, unknown> | null = parsed.data.state
      ? Object.fromEntries(
          Object.entries(parsed.data.state).filter(([key]) => !/token|secret|password|key/i.test(key)),
        )
      : null;

    const db = await getDb();
    await db
      .update(installationState)
      .set({
        onboardingStep: parsed.data.step,
        ...(parsed.data.state !== undefined ? { onboardingState: cleanState } : {}),
      })
      .where(eq(installationState.id, 1));
    return noStoreJson({ ok: true, step: parsed.data.step, state: cleanState });
  });
}
