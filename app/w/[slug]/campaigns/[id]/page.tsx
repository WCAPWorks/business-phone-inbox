import { notFound } from "next/navigation";
import { CampaignDetail } from "@/components/campaigns/campaign-detail";
import { loadWorkspace } from "@/lib/business/load";
import { checkLiveGates, pendingSendCount } from "@/lib/campaigns/sender";
import { getCampaignOrThrow, latestImport, listRecipients, recipientCounts } from "@/lib/campaigns/service";
import { isLiveCampaignSendEnabled } from "@/lib/env";

export const dynamic = "force-dynamic";

export default async function CampaignPage({ params }: { params: Promise<{ slug: string; id: string }> }) {
  const { slug, id } = await params;
  const { access } = await loadWorkspace(slug);
  let initial: unknown;
  try {
    const [campaign, counts, gates, latest, pending, recipients] = await Promise.all([
      getCampaignOrThrow(id, access.business.id),
      recipientCounts(id),
      checkLiveGates(id),
      latestImport(id),
      pendingSendCount(id),
      listRecipients({ campaignId: id, pageSize: 100 }),
    ]);
    initial = JSON.parse(
      JSON.stringify({
        campaign,
        counts,
        gates,
        latestImport: latest,
        pendingSendable: pending,
        liveCampaignsEnabled: isLiveCampaignSendEnabled(),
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
