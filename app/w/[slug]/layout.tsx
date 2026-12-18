import { sha256Hex } from "@/lib/crypto";
import { PushLifecycle } from "@/components/pwa/push-lifecycle";
import { IncomingCallOverlay } from "@/components/calls/incoming-call-overlay";
import { WorkspaceRail } from "@/components/workspace/workspace-rail";
import { MobileTabBar } from "@/components/workspace/mobile-tab-bar";
import { WorkspaceMain } from "@/components/workspace/workspace-main";
import { loadWorkspace } from "@/lib/business/load";
import { getEnv } from "@/lib/env";
import { canMintInboundVoiceToken } from "@/lib/voice/inbound-token";

export const dynamic = "force-dynamic";

export default async function WorkspaceLayout({
  children,
  params,
}: {
  children: React.ReactNode;
  params: Promise<{ slug: string }>;
}) {
  const { slug } = await params;
  const { user, access } = await loadWorkspace(slug);
  const accentStyle = { "--brand-accent": access.business.accentColor ?? "#0e7c5b" } as React.CSSProperties;
  const inboundVoiceReady = canMintInboundVoiceToken(access.business.voiceMode, getEnv());
  return (
    <div className="contents" style={accentStyle}>
      <PushLifecycle userId={user.id} recipient={sha256Hex(user.id)} />
      {inboundVoiceReady ? <IncomingCallOverlay businessSlug={slug} /> : null}
      <WorkspaceRail businessSlug={access.business.slug} businessName={access.business.name} />
      <MobileTabBar businessSlug={access.business.slug} />
      <WorkspaceMain>{children}</WorkspaceMain>
      <div id="portal-host" data-obp-portal-host className="contents" />
    </div>
  );
}
