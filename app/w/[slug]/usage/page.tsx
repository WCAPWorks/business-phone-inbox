import { UsageView } from "@/components/usage/usage-view";
import { loadWorkspace } from "@/lib/business/load";

export const dynamic = "force-dynamic";

export default async function UsagePage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const { access } = await loadWorkspace(slug);
  return <UsageView key={access.business.id} businessSlug={access.business.slug} />;
}
