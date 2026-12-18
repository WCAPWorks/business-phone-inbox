import { SettingsView } from "@/components/settings/settings-view";
import { loadWorkspace } from "@/lib/business/load";
import { getEnv, isVoiceEnabled, resolveAuthProvider } from "@/lib/env";
import { formatPhoneDisplay } from "@/lib/phone";

export const dynamic = "force-dynamic";

export default async function SettingsPage({ params, searchParams }: { params: Promise<{ slug: string }>; searchParams: Promise<{ welcome?: string }> }) {
  const { slug } = await params;
  const { welcome } = await searchParams;
  const { user, access, memberships, phone, operator } = await loadWorkspace(slug);
  const env = getEnv();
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
      voiceEnabled={isVoiceEnabled(env)}
      role={access.membership.role}
      currentUserId={user.id}
      authProvider={resolveAuthProvider()}
      welcome={welcome === "twilio" ? "twilio" : undefined}
    />
  );
}
