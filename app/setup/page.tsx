"use client";

import { NOTICE_VERSION } from "@/lib/notice";
import { useEffect, useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { CheckCircle2, KeyRound, Phone, ShieldCheck, Sparkles } from "lucide-react";
import { api, ApiError } from "@/lib/client/api";
import { AccentPicker } from "@/components/settings/accent-picker";
import { DEFAULT_ACCENT_COLOR } from "@/lib/branding";

const COMMON_TIME_ZONES = [
  "UTC",
  "America/Toronto",
  "America/Vancouver",
  "America/New_York",
  "America/Chicago",
  "America/Denver",
  "America/Los_Angeles",
  "America/Halifax",
  "America/Mexico_City",
  "America/Sao_Paulo",
  "Europe/London",
  "Europe/Amsterdam",
  "Europe/Berlin",
  "Africa/Johannesburg",
  "Asia/Dubai",
  "Asia/Karachi",
  "Asia/Kolkata",
  "Asia/Singapore",
  "Asia/Tokyo",
  "Australia/Sydney",
  "Pacific/Auckland",
];

function slugSuggestion(name: string) {
  return name.trim().toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 48);
}

export default function SetupPage() {
  const router = useRouter();
  const [status, setStatus] = useState<"checking" | "open" | "done" | "error">("checking");
  const [signedIn, setSignedIn] = useState<boolean | null>(null);
  const [token, setToken] = useState("");
  const [workspaceName, setWorkspaceName] = useState("");
  const [slug, setSlug] = useState("");
  const [slugTouched, setSlugTouched] = useState(false);
  const [phone, setPhone] = useState("");
  const [accentColor, setAccentColor] = useState<string>(DEFAULT_ACCENT_COLOR);
  const [timeZone, setTimeZone] = useState(() => Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const s = await api<{ initialized: boolean }>("/api/install/status");
        if (cancelled) return;
        setStatus(s.initialized ? "done" : "open");
      } catch {
        if (!cancelled) setStatus("error");
      }
      try {
        await api("/api/session");
        if (!cancelled) setSignedIn(true);
      } catch {
        if (!cancelled) setSignedIn(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  const effectiveSlug = useMemo(
    () => (slugTouched ? slug : slugSuggestion(workspaceName)),
    [slug, slugTouched, workspaceName],
  );

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const result = await api<{ slug: string }>("/api/install/claim", {
        method: "POST",
        body: JSON.stringify({
          token: token.trim(),
          noticeVersion: NOTICE_VERSION,
          workspaceName: workspaceName.trim(),
          slug: effectiveSlug || undefined,
          phoneE164: phone.trim() || null,
          timeZone,
          accentColor,
        }),
      });
      router.push(`/w/${result.slug}/settings?welcome=twilio`);
      router.refresh();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Setup could not be completed. Try again.");
      setBusy(false);
    }
  }

  return (
    <main className="auth-glow screen-narrow flex min-h-[100dvh] flex-col px-5 pb-[calc(var(--sab)+32px)] pt-[calc(var(--sat)+28px)]">
      <div className="mx-auto w-full max-w-md">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src="/icons/icon-192.png" alt="" width={56} height={56} className="mx-auto mb-3 h-[56px] w-[56px] rounded-[14px]" />
        <p className="text-center text-[13px] font-semibold tracking-wide text-brand uppercase">Business Phone Inbox</p>
        <h1 className="mt-2 text-center text-[28px] font-bold tracking-tight text-ink">Set up your business phone</h1>
        <p className="mt-2 text-center text-[15px] leading-snug text-muted">
          Your business calls and texts. All in one place. No software subscription.
        </p>

        <aside className="mt-4 rounded-2xl bg-surface p-4 text-sm leading-6 text-ink">
          <strong>Before connecting a number</strong>
          <p>You run this app and pay for hosting, Twilio and forwarded calls. Protect accounts, check charges and back up your data. Register senders where required, get consent, honour requests to stop and protect recordings.</p>
          <p>Do not use this app for emergency calls. Keep a separate phone available. We provide the app as is, without warranty and with limited liability where the law allows. <a className="underline underline-offset-2" href="/legal.html" target="_blank" rel="noopener">Legal &amp; About</a></p>
        </aside>
        {status === "checking" ? (
          <p role="status" className="mt-10 text-center text-[15px] text-muted">Checking this installation…</p>
        ) : status === "done" ? (
          <div className="mt-10 rounded-[22px] bg-surface p-5 text-center">
            <CheckCircle2 className="mx-auto h-10 w-10 text-success" aria-hidden />
            <h2 className="mt-3 text-[18px] font-semibold text-ink">This installation is already set up</h2>
            <p className="mt-1 text-[14px] leading-snug text-muted">
              Sign in with your administrator account to open your business inbox.
            </p>
            <button
              type="button"
              onClick={() => router.push("/")}
              className="ios-press mt-4 flex h-[50px] w-full items-center justify-center rounded-[18px] bg-brand text-[16px] font-semibold text-white"
            >
              Open my inbox
            </button>
          </div>
        ) : status === "error" ? (
          <p role="alert" className="mt-10 rounded-[18px] bg-surface p-4 text-center text-[15px] text-danger">
            Setup status could not be checked. Confirm the database is connected, then reload this page.
          </p>
        ) : signedIn === false ? (
          <div className="mt-10 rounded-[22px] bg-surface p-5">
            <ShieldCheck className="h-8 w-8 text-brand" aria-hidden />
            <h2 className="mt-3 text-[18px] font-semibold text-ink">First, sign in</h2>
            <p className="mt-1 text-[14px] leading-snug text-muted">
              Sign in or create your account. Then return here with the one-time setup code from your hosting provider’s settings.
            </p>
            <button
              type="button"
              onClick={() => router.push("/login?from=/setup")}
              className="ios-press mt-4 flex h-[50px] w-full items-center justify-center rounded-[18px] bg-brand text-[16px] font-semibold text-white"
            >
              Sign in to continue
            </button>
          </div>
        ) : (
          <form onSubmit={submit} className="mt-8 space-y-4">
            <Step number={1} icon={<KeyRound className="h-5 w-5" aria-hidden />} title="One-time setup code">
              <p className="text-[13px] leading-snug text-muted">
                Enter the code saved in your server settings. Keep it private. The first person to use it becomes the administrator.
              </p>
              <input
                required
                type="password"
                autoComplete="off"
                value={token}
                onChange={(e) => setToken(e.target.value)}
                placeholder="Paste your setup code"
                aria-label="One-time setup code"
                className="mt-2 min-h-[48px] w-full rounded-[14px] bg-surface2 px-[14px] text-[16px] text-ink outline-none focus-visible:ring-2 focus-visible:ring-brand"
              />
            </Step>

            <Step number={2} icon={<Sparkles className="h-5 w-5" aria-hidden />} title="Your business">
              <label className="block text-[13px] font-medium text-muted" htmlFor="setup-name">Business name</label>
              <input
                id="setup-name"
                required
                value={workspaceName}
                onChange={(e) => setWorkspaceName(e.target.value)}
                placeholder="e.g. Maple Dental"
                className="obp-select mt-1 min-h-[48px] w-full rounded-[14px] bg-surface2 px-[14px] text-[16px] text-ink outline-none focus-visible:ring-2 focus-visible:ring-brand"
              />
              <label className="mt-3 block text-[13px] font-medium text-muted" htmlFor="setup-slug">Web address</label>
              <input
                id="setup-slug"
                value={effectiveSlug}
                onChange={(e) => {
                  setSlugTouched(true);
                  setSlug(e.target.value);
                }}
                placeholder="maple-dental"
                className="obp-select mt-1 min-h-[48px] w-full rounded-[14px] bg-surface2 px-[14px] text-[16px] text-ink outline-none focus-visible:ring-2 focus-visible:ring-brand"
              />
              <p className="mt-1 text-[12px] leading-snug text-muted">Letters, numbers, and dashes. This becomes part of your web address, you can change it later.</p>
              <label className="mt-3 block text-[13px] font-medium text-muted" htmlFor="setup-tz">Time zone</label>
              <select id="setup-tz" value={timeZone} onChange={(e) => setTimeZone(e.target.value)} className="obp-select mt-1 min-h-[48px] w-full rounded-[14px] bg-surface2 px-[14px] text-[16px] text-ink outline-none focus-visible:ring-2 focus-visible:ring-brand">
                {COMMON_TIME_ZONES.map((tz) => (
                  <option key={tz} value={tz}>{tz.replace(/_/g, " ")}</option>
                ))}
                {!COMMON_TIME_ZONES.includes(timeZone) ? <option value={timeZone}>{timeZone.replace(/_/g, " ")}</option> : null}
              </select>
              <p className="mt-1 text-[12px] leading-snug text-muted">Pre-filled from your device. Message times use this zone, you can change it any time in Settings.</p>
              <span className="mt-4 block text-[13px] font-medium text-muted" id="setup-accent-label">Accent colour</span>
              <div className="mt-2" aria-labelledby="setup-accent-label">
                <AccentPicker value={accentColor} onChange={setAccentColor} />
              </div>
              <p className="mt-1 text-[12px] leading-snug text-muted">Buttons and your outgoing messages use this colour for everyone in this workspace. You can change it later in Settings.</p>
            </Step>

            <Step number={3} icon={<Phone className="h-5 w-5" aria-hidden />} title="Business phone number (optional now)">
              <p className="text-[13px] leading-snug text-muted">
                Add the number customers text and call. You can connect Twilio and verify messaging in
                Settings right after. Leave blank to finish later.
              </p>
              <input
                value={phone}
                onChange={(e) => setPhone(e.target.value)}
                placeholder="+1 555 010 0000"
                inputMode="tel"
                aria-label="Business phone number"
                className="mt-2 min-h-[48px] w-full rounded-[14px] bg-surface2 px-[14px] text-[16px] text-ink outline-none focus-visible:ring-2 focus-visible:ring-brand"
              />
            </Step>

            {error ? (
              <p role="alert" className="rounded-[14px] bg-surface px-4 py-3 text-[14px] leading-snug text-danger">{error}</p>
            ) : null}

            <label className="flex items-start gap-3 text-sm text-ink">
              <input type="checkbox" required className="mt-1 size-5 shrink-0" />
              I have read the safety notice and my responsibilities. This installation saves my account ID, the date and time, and the notice version ({NOTICE_VERSION}). The Apache License is unchanged.
            </label>
            <button
              type="submit"
              disabled={busy || signedIn === null}
              className="ios-press flex h-[54px] w-full items-center justify-center rounded-[18px] bg-brand text-[17px] font-semibold text-white disabled:opacity-60"
            >
              {busy ? "Setting up…" : "Create my business phone"}
            </button>
            <p className="text-center text-[12px] leading-snug text-faint">
              You become the owner, full control of this business, its team, and its phone settings. Invite your team from Settings at any time. Originally built by WCAP Works.
            </p>
          </form>
        )}
      </div>
    </main>
  );
}

function Step({ number, icon, title, children }: { number: number; icon: React.ReactNode; title: string; children: React.ReactNode }) {
  return (
    <section className="rounded-[22px] bg-surface p-5">
      <div className="flex items-center gap-2.5">
        <span className="flex h-8 w-8 items-center justify-center rounded-full bg-brand-soft text-[14px] font-bold text-brand">{number}</span>
        <span className="text-brand">{icon}</span>
        <h2 className="text-[17px] font-semibold text-ink">{title}</h2>
      </div>
      <div className="mt-3">{children}</div>
    </section>
  );
}
