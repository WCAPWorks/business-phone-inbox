import { redirect } from "next/navigation";
import { UsageView } from "@/components/usage/usage-view";
import { loadWorkspace } from "@/lib/business/load";
import { workspacePath } from "@/lib/business/paths";
import { roleHasPermission } from "@/lib/business/permissions";

export const dynamic = "force-dynamic";

export default async function UsagePage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const { access } = await loadWorkspace(slug);
  if (!roleHasPermission(access.membership.role, "view_usage")) {
    redirect(workspacePath(access.business.slug, "/inbox"));
  }
  return <UsageView key={access.business.id} businessSlug={access.business.slug} />;
}
