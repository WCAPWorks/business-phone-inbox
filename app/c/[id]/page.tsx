import { notFound, redirect } from "next/navigation";
import { requireSession } from "@/lib/business/load";
import { workspacePath } from "@/lib/business/paths";
import { findAuthorizedConversation } from "@/lib/messages/queries";

export const dynamic = "force-dynamic";

export default async function LegacyConversationPage({ params }: { params: Promise<{ id: string }> }) {
  const user = await requireSession();
  const { id } = await params;
  const conversation = await findAuthorizedConversation(user.id, id);
  if (!conversation) notFound();
  redirect(workspacePath(conversation.slug, `/c/${conversation.id}`));
}
