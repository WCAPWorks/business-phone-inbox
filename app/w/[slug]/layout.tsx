import { sha256Hex } from "@/lib/crypto";
import { DEFAULT_ACCENT_COLOR } from "@/lib/branding";
import { PushLifecycle } from "@/components/pwa/push-lifecycle";
import { IncomingCallOverlay } from "@/components/calls/incoming-call-overlay";
import { WorkspaceRail } from "@/components/workspace/workspace-rail";
import { MobileTabBar } from "@/components/workspace/mobile-tab-bar";
import { WorkspaceMain } from "@/components/workspace/workspace-main";
import { WorkspaceThemeProvider } from "@/components/workspace/workspace-theme-provider";
import { loadWorkspace } from "@/lib/business/load";
import { getRuntimeTelecomConfig, canRuntimeMintInboundVoiceToken } from "@/lib/twilio/runtime-config";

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
  const initialUpdatedAt = access.business.updatedAt instanceof Date
    ? access.business.updatedAt.toISOString()
    : access.business.updatedAt ?? null;
  const runtimeConfig = await getRuntimeTelecomConfig();
  const inboundVoiceReady = canRuntimeMintInboundVoiceToken(access.business.voiceMode, runtimeConfig);
  return (
    <WorkspaceThemeProvider
      businessId={access.business.id}
      businessSlug={access.business.slug}
      initialAccent={access.business.accentColor ?? DEFAULT_ACCENT_COLOR}
      initialUpdatedAt={initialUpdatedAt}
    >
      <PushLifecycle userId={user.id} recipient={sha256Hex(user.id)} />
      {inboundVoiceReady ? <IncomingCallOverlay businessSlug={slug} /> : null}
      <WorkspaceRail businessSlug={access.business.slug} businessName={access.business.name} />
      <MobileTabBar businessSlug={access.business.slug} />
      <WorkspaceMain>{children}</WorkspaceMain>
      <div id="portal-host" data-obp-portal-host className="contents" />
    </WorkspaceThemeProvider>
  );
}
