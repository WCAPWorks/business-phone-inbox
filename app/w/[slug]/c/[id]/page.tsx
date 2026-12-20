import { notFound } from "next/navigation";
import { InboxView } from "@/components/inbox/inbox-view";
import { ThreadView } from "@/components/messages/thread";
import { loadWorkspace } from "@/lib/business/load";
import { roleHasPermission } from "@/lib/business/permissions";
import { getEnv } from "@/lib/env";
import { getConversation, inboxPage, listMessages, markRead, threadRevision, unreadConversationCount } from "@/lib/messages/queries";
import { formatPhoneDisplay } from "@/lib/phone";
import { getRuntimeTelecomConfig } from "@/lib/twilio/runtime-config";

export const dynamic = "force-dynamic";

export default async function ConversationPage({ params }: { params: Promise<{ slug: string; id: string }> }) {
  const { slug, id } = await params;
  const { user, access, memberships, phone } = await loadWorkspace(slug);
  const env = getEnv();

  // Parallelize independent queries to eliminate the sequential DB waterfall.
  const [conversation, items, inboxResult, unread, runtimeConfig] = await Promise.all([
    getConversation(access.business.id, id),
    listMessages({ businessId: access.business.id, businessSlug: access.business.slug, conversationId: id }),
    inboxPage({ businessId: access.business.id, userId: user.id }),
    unreadConversationCount(user.id, access.business.id),
    getRuntimeTelecomConfig(),
  ]);
  if (!conversation) notFound();

  // Advance read cursor cleanly to the observed summary timestamp.
  await markRead(user.id, access.business.id, id, conversation.lastMessageAt);

  return (
    <div className="lg:grid lg:h-dvh lg:grid-cols-[420px_minmax(0,1fr)]">
      <aside className="hidden lg:block lg:h-full lg:min-h-0 lg:border-r lg:border-separator" aria-label="Conversations">
        <InboxView
          key={access.business.id}
          businessSlug={access.business.slug}
          businessName={access.business.name}
          memberships={memberships}
          initialItems={inboxResult.items}
          initialNextCursor={inboxResult.nextCursor}
          initialUnread={unread}
          allowNewOutbound={runtimeConfig.allowNewOutbound}
          voiceEnabled={runtimeConfig.voiceEnabled}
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
        liveSend={runtimeConfig.liveSendEnabled}
        voiceEnabled={runtimeConfig.voiceEnabled}
        canDelete={roleHasPermission(access.membership.role, "manage_workspace")}
        embedded
      />
    </div>
  );
}
