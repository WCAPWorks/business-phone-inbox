import { notFound, redirect } from "next/navigation";
import { CampaignDetail } from "@/components/campaigns/campaign-detail";
import { loadWorkspace } from "@/lib/business/load";
import { workspacePath } from "@/lib/business/paths";
import { roleHasPermission } from "@/lib/business/permissions";
import { checkLiveGates, pendingSendCount } from "@/lib/campaigns/sender";
import { getCampaignOrThrow, latestImport, listRecipients, recipientCounts } from "@/lib/campaigns/service";
import { getRuntimeTelecomConfig } from "@/lib/twilio/runtime-config";

export const dynamic = "force-dynamic";

export default async function CampaignPage({ params }: { params: Promise<{ slug: string; id: string }> }) {
  const { slug, id } = await params;
  const { access } = await loadWorkspace(slug);
  if (!roleHasPermission(access.membership.role, "manage_campaigns")) {
    redirect(workspacePath(access.business.slug, "/inbox"));
  }
  let initial: unknown;
  try {
    const campaign = await getCampaignOrThrow(id, access.business.id);
    const [counts, gates, latest, pending, recipients, runtimeConfig] = await Promise.all([
      recipientCounts(id, access.business.id),
      checkLiveGates(id, access.business.id),
      latestImport(id, access.business.id),
      pendingSendCount(id, access.business.id),
      listRecipients({ campaignId: id, businessId: access.business.id, pageSize: 100 }),
      getRuntimeTelecomConfig(),
    ]);
    initial = JSON.parse(
      JSON.stringify({
        campaign,
        counts,
        gates,
        latestImport: latest,
        pendingSendable: pending,
        liveCampaignsEnabled: runtimeConfig.allowLiveSmsCampaigns,
        initialRecipients: { items: recipients.items, hasMore: recipients.hasMore },
      }),
    );
  } catch {
    notFound();
  }
  return (
    <CampaignDetail
      key={`${access.business.id}:${id}`}
      campaignId={id}
      businessSlug={access.business.slug}
      initial={initial as never}
    />
  );
}
