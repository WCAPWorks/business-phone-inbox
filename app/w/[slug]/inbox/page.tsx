import { MessageSquare } from "lucide-react";
import { InboxView } from "@/components/inbox/inbox-view";
import { loadWorkspace } from "@/lib/business/load";
import { roleHasPermission } from "@/lib/business/permissions";
import { getEnv, isVoiceEnabled } from "@/lib/env";
import { inboxPage, unreadConversationCount } from "@/lib/messages/queries";
import { formatPhoneDisplay } from "@/lib/phone";

export const dynamic = "force-dynamic";

export default async function InboxPage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const { user, access, memberships, phone } = await loadWorkspace(slug);
  const { items, nextCursor } = await inboxPage({ businessId: access.business.id, userId: user.id });
  const unread = await unreadConversationCount(user.id, access.business.id);
  const env = getEnv();
  return (
    <div className="lg:grid lg:h-dvh lg:grid-cols-[420px_minmax(0,1fr)]">
      <div className="lg:h-full lg:min-h-0 lg:border-r lg:border-separator">
        <InboxView
          key={access.business.id}
          businessSlug={access.business.slug}
          businessName={access.business.name}
          memberships={memberships}
          initialItems={items}
          initialNextCursor={nextCursor}
          initialUnread={unread}
          allowNewOutbound={env.ALLOW_NEW_OUTBOUND}
          voiceEnabled={isVoiceEnabled(env)}
          callerIdDisplay={phone ? formatPhoneDisplay(phone.phoneE164) : null}
          embedded
          canDelete={roleHasPermission(access.membership.role, "manage_workspace")}
        />
      </div>
      <div className="hidden flex-col items-center justify-center gap-3 px-8 text-center lg:flex" aria-hidden>
        <MessageSquare className="h-10 w-10 text-faint" />
        <p className="text-[17px] font-semibold text-ink">Select a conversation</p>
        <p className="max-w-[320px] text-[14px] leading-snug text-muted">
          Pick a conversation on the left to read and reply.
        </p>
      </div>
    </div>
  );
}
