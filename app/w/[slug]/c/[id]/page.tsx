import { notFound } from "next/navigation";
import { InboxView } from "@/components/inbox/inbox-view";
import { ThreadView } from "@/components/messages/thread";
import { loadWorkspace } from "@/lib/business/load";
import { roleHasPermission } from "@/lib/business/permissions";
import { getEnv, isLiveSendEnabled, isVoiceEnabled } from "@/lib/env";
import { getConversation, inboxPage, listMessages, markRead, threadRevision, unreadConversationCount } from "@/lib/messages/queries";
import { formatPhoneDisplay } from "@/lib/phone";

export const dynamic = "force-dynamic";

export default async function ConversationPage({ params }: { params: Promise<{ slug: string; id: string }> }) {
  const { slug, id } = await params;
  const { user, access, memberships, phone } = await loadWorkspace(slug);
  const conversation = await getConversation(access.business.id, id);
  if (!conversation) notFound();
  await markRead(user.id, access.business.id, id, conversation.lastMessageAt);
  const items = await listMessages({ businessId: access.business.id, businessSlug: access.business.slug, conversationId: id });
  const env = getEnv();
  const { items: inboxItems, nextCursor } = await inboxPage({ businessId: access.business.id, userId: user.id });
  const unread = await unreadConversationCount(user.id, access.business.id);
  return (
    <div className="lg:grid lg:h-dvh lg:grid-cols-[420px_minmax(0,1fr)]">
      <aside className="hidden lg:block lg:h-full lg:min-h-0 lg:border-r lg:border-separator" aria-label="Conversations">
        <InboxView
          key={`list:${access.business.id}`}
          businessSlug={access.business.slug}
          businessName={access.business.name}
          memberships={memberships}
          initialItems={inboxItems}
          initialNextCursor={nextCursor}
          initialUnread={unread}
          allowNewOutbound={env.ALLOW_NEW_OUTBOUND}
          voiceEnabled={isVoiceEnabled(env)}
          callerIdDisplay={phone ? formatPhoneDisplay(phone.phoneE164) : null}
          embedded
          canDelete={roleHasPermission(access.membership.role, "manage_workspace")}
          activeConversationId={conversation.id}
        />
      </aside>
      <ThreadView
        key={`${access.business.id}:${conversation.id}`}
        businessSlug={access.business.slug}
        businessName={access.business.name}
        callerIdDisplay={phone ? formatPhoneDisplay(phone.phoneE164) : null}
        conversation={{
          id: conversation.id,
          displayName: conversation.displayName,
          phone: conversation.remotePhoneE164,
          phoneDisplay: formatPhoneDisplay(conversation.remotePhoneE164),
          optedOut: Boolean(conversation.optedOutAt),
        }}
        initialMessages={items}
        initialRevision={threadRevision(conversation)}
        maxSegments={env.MAX_SMS_SEGMENTS_PER_MESSAGE}
        liveSend={isLiveSendEnabled(env)}
        voiceEnabled={isVoiceEnabled(env)}
        canDelete={roleHasPermission(access.membership.role, "manage_workspace")}
        embedded
      />
    </div>
  );
}
