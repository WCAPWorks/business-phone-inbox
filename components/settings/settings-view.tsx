"use client";

import Link from "next/link";
import { useEffect, useState, useSyncExternalStore } from "react";
import { Bell, ChevronLeft, ChevronRight } from "lucide-react";
import { signOutAction } from "@/app/login/actions";
import { PreflightPanel } from "@/components/calls/preflight-panel";
import { TeamManager } from "@/components/settings/team-manager";
import { WorkspaceSettingsForm } from "@/components/settings/workspace-settings";
import { TwilioConnectionCard } from "@/components/settings/twilio-connection";
import { SecuritySettings } from "@/components/settings/security-settings";
import { SoftwareUpdates } from "@/components/settings/software-updates";
import { APP_VERSION } from "@/lib/constants";
import { WorkspaceSwitcher } from "@/components/workspace/switcher";
import { enablePush, preparePushLogout, pushHealth, reconcilePush } from "@/lib/client/push";
import { workspacePath } from "@/lib/business/paths";
import {
  DEFAULT_CALL_MODE,
  getPreferredCallMode,
  setPreferredCallMode,
  type CallModePreference,
} from "@/lib/voice/call-mode";

function standalone() {
  if (typeof window === "undefined") return false;
  return window.matchMedia("(display-mode: standalone)").matches || Boolean((navigator as Navigator & { standalone?: boolean }).standalone);
}

export function SettingsView({
  businessSlug,
  businessName,
  businessPhone,
  memberships,
  operator,
  email,
  name,
  voiceEnabled,
  role,
  currentUserId,
  authProvider,
  welcome,
}: {
  businessSlug: string;
  businessName: string;
  businessPhone: string | null;
  memberships: Array<{ slug: string; name: string }>;
  operator: { cellularCallingEnabled: boolean; callbackConfigured: boolean; callbackMasked: string | null };
  email: string;
  name: string;
  voiceEnabled: boolean;
  role: string;
  currentUserId: string;
  authProvider: string;
  welcome?: string;
}) {
  const [confirmingSignOut, setConfirmingSignOut] = useState(false);
  const health = useSyncExternalStore(pushHealth.subscribe, pushHealth.getSnapshot, pushHealth.getServerSnapshot);
  const [installed, setInstalled] = useState(true);
  const [status, setStatus] = useState<string | null>(null);
  const [enabling, setEnabling] = useState(false);
  const [callMode, setCallMode] = useState<CallModePreference>(DEFAULT_CALL_MODE);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      setCallMode(getPreferredCallMode() ?? DEFAULT_CALL_MODE);
    }, 0);
    return () => window.clearTimeout(timer);
  }, []);

  function chooseCallMode(mode: CallModePreference) {
    setCallMode(mode);
    setPreferredCallMode(mode);
  }

  useEffect(() => {
    const timer = window.setTimeout(() => {
      setInstalled(standalone());
      void reconcilePush();
    }, 0);
    return () => window.clearTimeout(timer);
  }, []);

  async function enable() {
    if (!installed && /iPhone|iPad|iPod/.test(navigator.userAgent)) {
      setStatus("Install to the Home Screen first, then enable notifications."); return;
    }
    setEnabling(true);
    try {
      const result = await enablePush();
      setStatus(result === "operational" ? "Registered for every business you can access. Delivery still depends on your device and network."
        : "Could not connect notifications. Check permission and connection, then reconnect.");
    } finally { setEnabling(false); }
  }

  const notificationValue = {
    checking: "Checking…", operational: "Operational", missing: "Registration missing",
    denied: "Permission denied", unsupported: "Unsupported", configuration: "Configuration problem",
    problem: "Connection problem", delivery: "Delivery problem", off: "Off",
  }[health];

  return (
    <div className="screen-narrow settings-screen flex h-[100dvh] flex-col" style={{ paddingTop: "var(--sat)" }}>
      <header className="glass-nav z-10 flex items-center px-2 py-1.5">
        <Link href={workspacePath(businessSlug, "/inbox")} aria-label="Back to Messages" className="ios-press chrome-press flex h-11 w-11 items-center justify-center rounded-full text-brand">
          <ChevronLeft className="h-7 w-7" strokeWidth={2.25} />
        </Link>
        <h1 className="flex-1 text-center text-[17px] font-semibold">Settings</h1>
        <span className="w-11" />
      </header>

      <div className="smooth-scroll flex-1 overflow-y-auto px-4 pb-[calc(var(--sab)+24px)] pt-2">
        {welcome === "twilio" ? (
          <p role="status" className="mt-2 rounded-[16px] bg-brand-soft px-4 py-3 text-[14px] leading-snug text-ink">
            Your business phone is created. Finish connecting your number under Phone connection below, then open Messages from the back arrow.
          </p>
        ) : null}
        <SectionHeader>Account</SectionHeader>
        <section className="overflow-hidden rounded-[18px] bg-surface">
          <Row label="Name" value={name} />
          <Row label="Email" value={email} />
          <div className="flex min-h-[52px] items-center justify-between gap-4 border-t border-hairline px-4">
            <span className="shrink-0 text-[16px]">Business</span>
            <WorkspaceSwitcher current={{ slug: businessSlug, name: businessName }} memberships={memberships} />
          </div>
          <Row label="Business number" value={businessPhone ?? "Not configured"} last />
        </section>
        <p className="px-4 py-2 text-sm text-muted">Business Phone Inbox v1.1.1 · <a className="underline underline-offset-2" href="/legal.html" target="_blank" rel="noopener">Legal &amp; About</a></p>

        <SectionHeader>Notifications</SectionHeader>
        <section className="overflow-hidden rounded-[18px] bg-surface">
          <Row label="Notifications" value={notificationValue} accent={health === "operational" ? "text-success" : undefined} />
          <Row label="Home Screen" value={installed ? "Installed" : "Safari"} last />
        </section>
        <p className="px-4 py-2 text-sm text-muted">Business Phone Inbox v1.1.1 · <a className="underline underline-offset-2" href="/legal.html" target="_blank" rel="noopener">Legal &amp; About</a></p>
        {!installed ? (
          <p className="mt-2 px-4 text-[13px] leading-snug text-muted">
            iPhone notifications need the installed app: Share, then Add to Home Screen, then open it from the Home Screen.
          </p>
        ) : null}
        {health !== "unsupported" && health !== "denied" ? (
          <button
            type="button"
            onClick={() => void enable()}
            disabled={enabling}
            className="ios-press mt-3 flex h-[50px] w-full items-center justify-center gap-2 rounded-[18px] bg-brand text-[17px] font-semibold text-white disabled:opacity-60"
          >
            <Bell className="h-[18px] w-[18px]" aria-hidden />
            {enabling ? "Connecting…" : health === "off" ? "Enable Notifications" : "Reconnect Notifications"}
          </button>
        ) : null}
        {health === "denied" ? (
          <p className="mt-2 px-4 text-[13px] leading-snug text-muted">
            Notifications are off. Turn them back on in iOS Settings → Notifications → Business Phone Inbox.
          </p>
        ) : null}
        {status ? (
          <p role="status" className="mt-2 px-4 text-[13px] leading-snug">
            {status}
          </p>
        ) : null}

        <SectionHeader>Calls</SectionHeader>
        <section className="overflow-hidden rounded-[18px] bg-surface">
          <div className="flex min-h-[52px] items-center justify-between gap-4 px-4">
            <span className="shrink-0 text-[16px]">Voice calling</span>
            <span className={`text-[16px] ${voiceEnabled ? "text-success" : "text-muted"}`}>
              {voiceEnabled ? "On" : "Off"}
            </span>
          </div>
          <div className="border-t border-hairline px-4 py-3">
            <p className="text-[15px]">How you call customers</p>
            <div className="mt-2 flex gap-2" role="radiogroup" aria-label="Preferred call mode">
              <button
                type="button"
                role="radio"
                aria-checked={callMode === "cellular"}
                onClick={() => chooseCallMode("cellular")}
                className={`ios-press h-[44px] flex-1 rounded-2xl text-[15px] font-semibold ${
                  callMode === "cellular" ? "bg-brand text-white" : "bg-surface2"
                }`}
              >
                Cellular · reliable
              </button>
              <button
                type="button"
                role="radio"
                aria-checked={callMode === "browser"}
                onClick={() => chooseCallMode("browser")}
                className={`ios-press h-[44px] flex-1 rounded-2xl text-[15px] font-semibold ${
                  callMode === "browser" ? "bg-brand text-white" : "bg-surface2"
                }`}
              >
                Browser
              </button>
            </div>
            <p className="mt-2 text-[13px] leading-snug text-muted">
              Cellular calls your own phone first, then connects the customer. Customers see {businessName}
              {businessPhone ? ` (${businessPhone})` : ""}. Your callback{" "}
              {operator.callbackConfigured ? `is configured ${operator.callbackMasked}` : "is not configured yet"}.
            </p>
          </div>
          <Link href={workspacePath(businessSlug, "/calls")} className="row-press flex min-h-[52px] items-center justify-between gap-3 border-t border-hairline px-5">
            <span className="min-w-0 truncate text-[16px]">Call history & quality</span>
            <ChevronRight className="h-5 w-5 shrink-0 text-faint" aria-hidden />
          </Link>
        </section>
        <p className="px-4 py-2 text-sm text-muted">Business Phone Inbox v1.1.1 · <a className="underline underline-offset-2" href="/legal.html" target="_blank" rel="noopener">Legal &amp; About</a></p>
        {voiceEnabled ? <PreflightPanel /> : null}

        {authProvider === "better-auth" ? <SecuritySettings /> : null}
        {role === "owner" || role === "admin" ? (
          <>
            <TwilioConnectionCard businessSlug={businessSlug} />
          </>
        ) : null}
        <TeamManager businessSlug={businessSlug} role={role} currentUserId={currentUserId} />
        {role === "owner" || role === "admin" ? <WorkspaceSettingsForm businessSlug={businessSlug} /> : null}

        {role === "owner" || role === "admin" ? <SoftwareUpdates /> : null}
        <SectionHeader>App</SectionHeader>
        <section className="overflow-hidden rounded-[18px] bg-surface">
          <div className="flex min-h-[52px] items-center justify-between gap-4 px-4">
            <span className="shrink-0 text-[16px]">Appearance</span>
            <ThemeSelector />
          </div>
          <Link href={workspacePath(businessSlug, "/campaigns")} className="row-press flex min-h-[52px] items-center justify-between gap-3 px-5">
            <span className="min-w-0 truncate text-[16px]">SMS campaigns</span>
            <ChevronRight className="h-5 w-5 shrink-0 text-faint" aria-hidden />
          </Link>
          <Link href={workspacePath(businessSlug, "/contacts")} className="row-press flex min-h-[52px] items-center justify-between gap-3 border-t border-hairline px-5">
            <span className="min-w-0 truncate text-[16px]">Contacts</span>
            <ChevronRight className="h-5 w-5 shrink-0 text-faint" aria-hidden />
          </Link>
          <Link href={workspacePath(businessSlug, "/voicemails")} className="row-press flex min-h-[52px] items-center justify-between gap-3 border-t border-hairline px-5">
            <span className="min-w-0 truncate text-[16px]">Voicemail</span>
            <ChevronRight className="h-5 w-5 shrink-0 text-faint" aria-hidden />
          </Link>
          <Link href={workspacePath(businessSlug, "/usage")} className="row-press flex min-h-[52px] items-center justify-between gap-3 border-t border-hairline px-5">
            <span className="min-w-0 truncate text-[16px]">Usage &amp; exports</span>
            <ChevronRight className="h-5 w-5 shrink-0 text-faint" aria-hidden />
          </Link>
        </section>
        <p className="px-4 py-2 text-sm text-muted">Business Phone Inbox v1.1.1 · <a className="underline underline-offset-2" href="/legal.html" target="_blank" rel="noopener">Legal &amp; About</a></p>

        <form action={async () => {
          // The server also removes the device via its HttpOnly cookie.
          try { await preparePushLogout(); } catch { /* server-side cleanup remains authoritative */ }
          await signOutAction();
        }} className="mt-6">
          {confirmingSignOut ? (
            <div className="flex gap-2">
              <button type="submit" className="ios-press h-[50px] flex-1 rounded-[18px] bg-danger text-[17px] font-semibold text-white">
                Yes, sign out
              </button>
              <button
                type="button"
                onClick={() => setConfirmingSignOut(false)}
                className="ios-press h-[50px] flex-1 rounded-[18px] bg-surface text-[17px] font-semibold"
              >
                Keep me in
              </button>
            </div>
          ) : (
            <button
              type="button"
              onClick={() => setConfirmingSignOut(true)}
              className="ios-press h-[50px] w-full rounded-[18px] bg-surface text-[17px] font-semibold text-danger"
            >
              Sign out
            </button>
          )}
        </form>
        {confirmingSignOut ? (
          <p className="mt-2 px-4 text-center text-[13px] leading-snug text-muted">
            You&apos;ll need an email code to sign back in.
          </p>
        ) : null}
        <p className="mt-6 text-center text-[12px] text-faint">Business Phone Inbox {APP_VERSION}</p>
      </div>
    </div>
  );
}

function SectionHeader({ children }: { children: string }) {
  return <h2 className="px-4 pb-1.5 pt-5 text-[13px] font-medium uppercase tracking-[0.04em] text-muted">{children}</h2>;
}

function Row({ label, value, last, accent }: { label: string; value: string; last?: boolean; accent?: string }) {
  return (
    <div className={`flex min-h-[52px] items-center justify-between gap-4 px-4 ${last ? "" : "border-b border-hairline"}`}>
      <span className="min-w-0 truncate text-[16px]">{label}</span>
      <span className={`min-w-0 truncate text-right text-[16px] ${accent ?? "text-muted"}`}>{value}</span>
    </div>
  );
}

function ThemeSelector() {
  const [theme, setTheme] = useState<string>("system");
  useEffect(() => {
    const timer = window.setTimeout(() => {
      setTheme(window.localStorage.getItem("obp-theme") ?? "system");
    }, 0);
    return () => window.clearTimeout(timer);
  }, []);
  function choose(next: string) {
    setTheme(next);
    try {
      if (next === "system") {
        window.localStorage.removeItem("obp-theme");
        document.documentElement.removeAttribute("data-theme");
      } else {
        window.localStorage.setItem("obp-theme", next);
        document.documentElement.setAttribute("data-theme", next);
      }
    } catch {
      // Storage unavailable: theme applies to this visit only via the attribute.
      if (next !== "system") document.documentElement.setAttribute("data-theme", next);
    }
  }
  const options = [
    ["system", "System"],
    ["light", "Light"],
    ["dark", "Dark"],
  ] as const;
  return (
    <div className="flex rounded-full bg-surface2 p-0.5" role="radiogroup" aria-label="Appearance">
      {options.map(([value, label]) => (
        <button
          key={value}
          type="button"
          role="radio"
          aria-checked={theme === value}
          onClick={() => choose(value)}
          className={`ios-press h-[32px] rounded-full px-3 text-[13px] font-semibold ${theme === value ? "bg-brand text-white" : "text-muted"}`}
        >
          {label}
        </button>
      ))}
    </div>
  );
}
