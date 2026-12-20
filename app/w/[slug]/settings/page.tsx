import { SettingsView } from "@/components/settings/settings-view";
import { loadWorkspace } from "@/lib/business/load";
import { resolveAuthProvider } from "@/lib/env";
import { getRuntimeTelecomConfig } from "@/lib/twilio/runtime-config";
import { formatPhoneDisplay } from "@/lib/phone";

export const dynamic = "force-dynamic";

export default async function SettingsPage({ params, searchParams }: { params: Promise<{ slug: string }>; searchParams: Promise<{ welcome?: string }> }) {
  const { slug } = await params;
  const { welcome } = await searchParams;
  const [{ user, access, memberships, phone, operator }, runtimeConfig] = await Promise.all([
    loadWorkspace(slug),
    getRuntimeTelecomConfig(),
  ]);
  return (
    <SettingsView
      key={access.business.id}
      businessSlug={access.business.slug}
      businessName={access.business.name}
      businessPhone={phone ? formatPhoneDisplay(phone.phoneE164) : null}
      memberships={memberships}
      operator={operator}
      email={user.email}
      name={user.name}
      voiceEnabled={runtimeConfig.voiceEnabled}
      role={access.membership.role}
      currentUserId={user.id}
      authProvider={resolveAuthProvider()}
      welcome={welcome === "twilio" ? "twilio" : undefined}
    />
  );
}
