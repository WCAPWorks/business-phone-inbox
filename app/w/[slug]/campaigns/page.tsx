import { redirect } from "next/navigation";
import { CampaignsList } from "@/components/campaigns/campaigns-list";
import { loadWorkspace } from "@/lib/business/load";
import { workspacePath } from "@/lib/business/paths";
import { roleHasPermission } from "@/lib/business/permissions";
import { listCampaigns } from "@/lib/campaigns/service";

export const dynamic = "force-dynamic";

export default async function CampaignsPage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const { access } = await loadWorkspace(slug);
  if (!roleHasPermission(access.membership.role, "manage_campaigns")) {
    redirect(workspacePath(access.business.slug, "/inbox"));
  }
  const items = await listCampaigns(access.business.id);
  return (
    <CampaignsList
      key={access.business.id}
      businessSlug={access.business.slug}
      initialItems={JSON.parse(JSON.stringify(items))}
    />
  );
}
