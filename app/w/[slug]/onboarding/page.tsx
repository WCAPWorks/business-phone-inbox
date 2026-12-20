import { eq } from "drizzle-orm";
import { redirect } from "next/navigation";
import { installationState } from "@/db/schema";
import { OnboardingWizard } from "@/components/onboarding/onboarding-wizard";
import { loadWorkspace } from "@/lib/business/load";
import { roleHasPermission } from "@/lib/business/permissions";
import { workspacePath } from "@/lib/business/paths";
import { getDb } from "@/lib/db";
import { getMaskedTelecomSummary } from "@/lib/twilio/runtime-config";

export const dynamic = "force-dynamic";

export default async function OnboardingPage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const { access } = await loadWorkspace(slug);
  if (!roleHasPermission(access.membership.role, "configure_telecom")) {
    redirect(workspacePath(access.business.slug, "/inbox"));
  }
  const db = await getDb();
  const [[install], summary] = await Promise.all([
    db.select({ onboardingStep: installationState.onboardingStep })
      .from(installationState)
      .where(eq(installationState.id, 1))
      .limit(1),
    getMaskedTelecomSummary(),
  ]);

  return (
    <OnboardingWizard
      businessSlug={access.business.slug}
      businessName={access.business.name}
      initialStep={install?.onboardingStep ?? null}
      initialSummary={summary}
    />
  );
}
