import { ContactsView } from "@/components/contacts/contacts-view";
import { loadWorkspace } from "@/lib/business/load";

export const dynamic = "force-dynamic";

export default async function ContactsPage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const { access } = await loadWorkspace(slug);
  return <ContactsView key={access.business.id} businessSlug={access.business.slug} />;
}
