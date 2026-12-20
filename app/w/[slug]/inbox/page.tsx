import { eq } from "drizzle-orm";
import { MessageSquare } from "lucide-react";
import { installationState } from "@/db/schema";
import { InboxView } from "@/components/inbox/inbox-view";
import { SetupStatusBanner } from "@/components/workspace/setup-status-banner";
import { loadWorkspace } from "@/lib/business/load";
import { roleHasPermission } from "@/lib/business/permissions";
import { getDb } from "@/lib/db";
import { inboxPage, unreadConversationCount } from "@/lib/messages/queries";
import { formatPhoneDisplay } from "@/lib/phone";
import { getRuntimeTelecomConfig } from "@/lib/twilio/runtime-config";

export const dynamic = "force-dynamic";

export default async function InboxPage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const { user, access, memberships, phone } = await loadWorkspace(slug);
  const canConfigure = roleHasPermission(access.membership.role, "configure_telecom");

  const [{ items, nextCursor }, unread, runtimeConfig, installRow] = await Promise.all([
    inboxPage({ businessId: access.business.id, userId: user.id }),
    unreadConversationCount(user.id, access.business.id),
    getRuntimeTelecomConfig(),
    canConfigure
      ? getDb()
          .then((db) =>
            db
              .select({ onboardingStep: installationState.onboardingStep })
              .from(installationState)
              .where(eq(installationState.id, 1))
              .limit(1),
          )
          .then((rows) => rows[0] ?? null)
          .catch(() => null)
      : Promise.resolve(null),
  ]);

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
          allowNewOutbound={runtimeConfig.allowNewOutbound}
          voiceEnabled={runtimeConfig.voiceEnabled}
          callerIdDisplay={phone ? formatPhoneDisplay(phone.phoneE164) : null}
          embedded
          canDelete={roleHasPermission(access.membership.role, "manage_workspace")}
          setupBanner={
            canConfigure ? (
              <SetupStatusBanner
                businessSlug={access.business.slug}
                onboardingStep={installRow?.onboardingStep ?? null}
                source={runtimeConfig.source}
              />
            ) : null
          }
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
