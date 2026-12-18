import { NewConversationView } from "@/components/inbox/new-conversation";
import { loadWorkspace } from "@/lib/business/load";
import { workspacePath } from "@/lib/business/paths";
import { getEnv } from "@/lib/env";
import { formatPhoneDisplay } from "@/lib/phone";

export const dynamic = "force-dynamic";

export default async function NewConversationPage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const { access, phone } = await loadWorkspace(slug);
  if (!getEnv().ALLOW_NEW_OUTBOUND) {
    return (
      <main className="screen-narrow flex h-[100dvh] flex-col items-center justify-center px-6 text-center" style={{ paddingTop: "var(--sat)" }}>
        <h1 className="text-[22px] font-bold tracking-tight text-ink">New conversations are not turned on yet</h1>
        <p className="mt-3 max-w-sm text-[15px] leading-snug text-muted">
          First add your business phone number and finish connecting Twilio under Settings → Phone connection.
          Existing conversations still work, this only affects starting brand-new ones.
        </p>
        <a
          href={workspacePath(access.business.slug, "/settings")}
          className="ios-press mt-6 flex h-[50px] items-center justify-center rounded-full bg-brand px-6 text-[16px] font-semibold text-white"
        >
          Open Settings
        </a>
      </main>
    );
  }
  return (
    <NewConversationView
      key={access.business.id}
      businessSlug={access.business.slug}
      businessName={access.business.name}
      callerIdDisplay={phone ? formatPhoneDisplay(phone.phoneE164) : null}
    />
  );
}
