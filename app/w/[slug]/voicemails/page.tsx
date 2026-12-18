import { VoicemailsView } from "@/components/voicemails/voicemails-view";
import { loadWorkspace } from "@/lib/business/load";

export const dynamic = "force-dynamic";

export default async function VoicemailsPage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const { access } = await loadWorkspace(slug);
  return <VoicemailsView key={access.business.id} businessSlug={access.business.slug} voiceMode={access.business.voiceMode} />;
}
