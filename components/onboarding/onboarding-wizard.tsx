"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import {
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  CheckCircle2,
  ExternalLink,
  MessageSquare,
  Phone,
  ShieldCheck,
  Users,
} from "lucide-react";
import { api, ApiError } from "@/lib/client/api";
import { withBusiness, workspacePath } from "@/lib/business/paths";
import { formatPhoneDisplay } from "@/lib/phone";
import { ErrorNotice } from "@/components/ui/error-notice";
import { AdminReauthPrompt } from "@/components/settings/admin-reauth-prompt";
import { DiagnosticsPanel } from "@/components/settings/diagnostics-panel";

type StepKey = "twilio" | "number" | "capabilities" | "review" | "verify";

const STEPS: Array<{ key: StepKey; label: string }> = [
  { key: "twilio", label: "Connect Twilio" },
  { key: "number", label: "Pick number" },
  { key: "capabilities", label: "Choose features" },
  { key: "review", label: "Review plan" },
  { key: "verify", label: "Verify" },
];

type Summary = {
  source: "env" | "app" | "unconfigured";
  credentialsConfigured: boolean;
  accountSidMasked: string | null;
  accountType: string | null;
  vault: { configured: boolean; errorCode: string | null };
  vaultError: { code: string; message: string } | null;
};

type DiscoveredNumber = {
  sid: string;
  phoneNumber: string;
  friendlyName: string | null;
  country: string | null;
  sms: boolean;
  mms: boolean;
  voice: boolean;
  assignedToCurrentWorkspace: boolean;
  assignedToOtherWorkspace: boolean;
  hasExternalSms: boolean;
  hasExternalVoice: boolean;
  looksLikeStudioFlow: boolean;
};

type Plan = {
  snapshotId: string;
  planHash: string;
  accountSidMasked: string;
  phoneNumber: string;
  proposedChanges: Array<{ field: string; from: string; to: string; note: string }>;
  resourcesToCreate: Array<{ kind: string; reason: string }>;
  conflicts: Array<{ id: string; field: "sms" | "voice"; title: string; detail: string }>;
  warnings: string[];
};

type ApplyResult = {
  status: "applied" | "partial_failure";
  snapshotId: string;
  phoneNumber: string;
  stepsLog: Array<{ step: string; status: string; detail: string; at: string }>;
  errorSummary: string | null;
  recoveryHint: string | null;
};

export function OnboardingWizard({
  businessSlug,
  businessName,
  initialStep,
  initialSummary,
}: {
  businessSlug: string;
  businessName: string;
  initialStep: string | null;
  initialSummary: Summary;
}) {
  const router = useRouter();
  const resolvedStart: StepKey =
    STEPS.some((s) => s.key === initialStep)
      ? (initialStep as StepKey)
      : initialSummary.source === "app"
        ? "number"
        : "twilio";

  const [step, setStep] = useState<StepKey>(resolvedStart);
  const [summary, setSummary] = useState<Summary>(initialSummary);
  const [accountSid, setAccountSid] = useState("");
  const [authToken, setAuthToken] = useState("");
  const [warnings, setWarnings] = useState<string[]>([]);
  const [numbers, setNumbers] = useState<DiscoveredNumber[]>([]);
  const [numbersLoaded, setNumbersLoaded] = useState(false);
  const [selectedSid, setSelectedSid] = useState<string>("");

  const [sms, setSms] = useState(true);
  const [outboundVoice, setOutboundVoice] = useState(false);
  const [voiceAnswerMode, setVoiceAnswerMode] = useState<"none" | "external_receptionist" | "in_app">("none");
  const [enableLiveSendNow, setEnableLiveSendNow] = useState(false);

  const [plan, setPlan] = useState<Plan | null>(null);
  const [confirmed, setConfirmed] = useState(false);
  const [ackConflicts, setAckConflicts] = useState<string[]>([]);
  const [applyResult, setApplyResult] = useState<ApplyResult | null>(null);

  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<{ message: string; code?: string; status?: number } | null>(null);
  const [reauthAction, setReauthAction] = useState<(() => void) | null>(null);

  const saveProgress = useCallback(
    async (nextStep: StepKey | "completed" | "skipped", extra?: Record<string, unknown>) => {
      try {
        await api(withBusiness(businessSlug, "/api/business/onboarding"), {
          method: "PATCH",
          body: JSON.stringify({
            step: nextStep,
            state: extra ?? { selectedSid: selectedSid || null, sms, outboundVoice, voiceAnswerMode },
          }),
        });
      } catch {
        // Non-fatal progress bookmark.
      }
    },
    [businessSlug, selectedSid, sms, outboundVoice, voiceAnswerMode],
  );

  const loadNumbers = useCallback(async () => {
    setBusy(true);
    setError(null);
    try {
      const res = await api<{ numbers: DiscoveredNumber[] }>(
        withBusiness(businessSlug, "/api/business/telecom/numbers"),
      );
      setNumbers(res.numbers);
      setNumbersLoaded(true);
      if (!selectedSid && res.numbers.length > 0) {
        const preferred = res.numbers.find((n) => n.assignedToCurrentWorkspace)
          ?? res.numbers.find((n) => !n.assignedToOtherWorkspace);
        if (preferred) setSelectedSid(preferred.sid);
      }
    } catch (err) {
      setError({
        message: err instanceof ApiError ? err.message : "Could not load your Twilio numbers.",
        code: err instanceof ApiError ? err.code : undefined,
        status: err instanceof ApiError ? err.status : undefined,
      });
    } finally {
      setBusy(false);
    }
  }, [businessSlug, selectedSid]);

  useEffect(() => {
    if (step === "number" && !numbersLoaded && summary.source !== "unconfigured") {
      const timer = window.setTimeout(() => {
        void loadNumbers();
      }, 0);
      return () => window.clearTimeout(timer);
    }
  }, [step, numbersLoaded, summary.source, loadNumbers]);

  async function doConnectTwilio() {
    setBusy(true);
    setError(null);
    setWarnings([]);
    try {
      const res = await api<{ summary: Summary; warnings: string[] }>(
        withBusiness(businessSlug, "/api/business/telecom/config"),
        {
          method: "PUT",
          body: JSON.stringify({
            accountSid: accountSid.trim(),
            authToken: authToken.trim(),
          }),
        },
      );
      setSummary(res.summary);
      setWarnings(res.warnings);
      setAuthToken("");
      setNumbersLoaded(false);
      await saveProgress("number");
      setStep("number");
    } catch (err) {
      if (err instanceof ApiError && err.status === 428) {
        setReauthAction(() => () => void doConnectTwilio());
        return;
      }
      setError({
        message: err instanceof ApiError ? err.message : "Could not connect to Twilio.",
        code: err instanceof ApiError ? err.code : undefined,
        status: err instanceof ApiError ? err.status : undefined,
      });
    } finally {
      setBusy(false);
    }
  }

  function connectTwilio(event: React.FormEvent) {
    event.preventDefault();
    void doConnectTwilio();
  }

  async function generatePlan() {
    if (!selectedSid) return;
    setBusy(true);
    setError(null);
    setPlan(null);
    setConfirmed(false);
    setAckConflicts([]);
    setApplyResult(null);
    try {
      const res = await api<{ plan: Plan }>(
        withBusiness(businessSlug, "/api/business/telecom/plan"),
        {
          method: "POST",
          body: JSON.stringify({
            twilioPhoneNumberSid: selectedSid,
            capabilities: {
              sms,
              outboundVoice,
              inboundVoice: voiceAnswerMode === "in_app",
              externalReceptionist: voiceAnswerMode === "external_receptionist",
              enableLiveSendNow,
            },
          }),
        },
      );
      setPlan(res.plan);
      await saveProgress("review");
      setStep("review");
    } catch (err) {
      setError({
        message: err instanceof ApiError ? err.message : "Could not build the setup plan.",
        code: err instanceof ApiError ? err.code : undefined,
        status: err instanceof ApiError ? err.status : undefined,
      });
    } finally {
      setBusy(false);
    }
  }

  async function applyPlan() {
    if (!plan) return;
    setBusy(true);
    setError(null);
    try {
      const result = await api<ApplyResult>(
        withBusiness(businessSlug, "/api/business/telecom/apply"),
        {
          method: "POST",
          body: JSON.stringify({
            snapshotId: plan.snapshotId,
            planHash: plan.planHash,
            confirmed,
            acknowledgeConflicts: ackConflicts,
          }),
        },
      );
      setApplyResult(result);
      if (result.status === "applied") {
        await saveProgress("verify");
        setStep("verify");
      }
    } catch (err) {
      if (err instanceof ApiError && err.status === 428) {
        setReauthAction(() => () => void applyPlan());
        return;
      }
      setError({
        message: err instanceof ApiError ? err.message : "Could not apply the setup plan.",
        code: err instanceof ApiError ? err.code : undefined,
        status: err instanceof ApiError ? err.status : undefined,
      });
    } finally {
      setBusy(false);
    }
  }

  async function skipForLater() {
    await saveProgress("skipped");
    router.push(workspacePath(businessSlug, "/inbox"));
    router.refresh();
  }

  async function finishOnboarding() {
    await saveProgress("completed");
    router.push(workspacePath(businessSlug, "/inbox"));
    router.refresh();
  }

  const currentIdx = STEPS.findIndex((s) => s.key === step);
  const allConflictsAcked = !plan || plan.conflicts.every((c) => ackConflicts.includes(c.id));

  return (
    <div className="screen-narrow flex min-h-[100dvh] flex-col px-4 pb-[calc(var(--sab)+32px)] pt-[calc(var(--sat)+16px)]">
      <div className="mx-auto w-full max-w-[600px]">
        <header className="flex items-center justify-between gap-2 pb-4">
          <div className="min-w-0">
            <p className="text-[12px] font-semibold tracking-wider text-brand uppercase">Setup guide · {businessName}</p>
            <h1 className="mt-0.5 text-[24px] font-bold tracking-tight text-ink">Connect your phone service</h1>
          </div>
          <button
            type="button"
            onClick={() => void skipForLater()}
            className="ios-press shrink-0 rounded-full bg-surface2 px-3.5 py-2 text-[13px] font-semibold text-muted hover:text-ink"
          >
            Finish later
          </button>
        </header>

        <nav aria-label="Setup steps" className="mb-5">
          <ol className="flex items-center gap-1.5">
            {STEPS.map((item, index) => {
              const done = index < currentIdx;
              const active = index === currentIdx;
              return (
                <li key={item.key} className="flex-1">
                  <div
                    className={`h-1.5 rounded-full transition-colors ${
                      done || active ? "bg-brand" : "bg-surface2"
                    }`}
                    aria-hidden
                  />
                  <span
                    className={`mt-1.5 hidden text-[11px] sm:block ${
                      active ? "font-semibold text-brand" : done ? "text-ink" : "text-faint"
                    }`}
                  >
                    {index + 1}. {item.label}
                  </span>
                </li>
              );
            })}
          </ol>
          <p className="mt-1.5 text-[12px] font-medium text-muted sm:hidden">
            Step {currentIdx + 1} of {STEPS.length}: {STEPS[currentIdx]?.label}
          </p>
        </nav>

        {error ? <ErrorNotice className="mb-4" error={{ ...error, context: "twilio" }} /> : null}

        {step === "twilio" ? (
          <section className="rounded-[22px] bg-surface p-5">
            <h2 className="text-[18px] font-semibold text-ink">1. Connect your Twilio account</h2>
            <p className="mt-1.5 text-[14.5px] leading-relaxed text-muted">
              Twilio provides your business phone number, texts, and calls. The software is free — Twilio bills your usage directly to your own Twilio account.
            </p>
            <p className="mt-1.5 text-[13px] leading-relaxed text-muted">
              Emergency calling (911 / 112 / 999) is not supported — always keep a regular phone available.
            </p>

            {summary.source === "env" ? (
              <div className="mt-4 rounded-[16px] bg-brand-soft p-4">
                <p className="text-[14.5px] font-semibold text-ink">Already connected by your host</p>
                <p className="mt-1 text-[13.5px] leading-snug text-muted">
                  Your Twilio credentials were entered in your hosting environment variables, so you don&apos;t need to re-enter them here.
                </p>
                <Link
                  href={workspacePath(businessSlug, "/settings")}
                  className="ios-press mt-3 inline-flex min-h-[42px] items-center gap-1.5 rounded-full bg-brand px-4 text-[14px] font-semibold text-white"
                >
                  View connection diagnostics
                  <ArrowRight className="h-4 w-4" aria-hidden />
                </Link>
              </div>
            ) : (
              <>
                {summary.vaultError ? (
                  <ErrorNotice
                    className="mt-4"
                    error={{ code: summary.vaultError.code, message: summary.vaultError.message, context: "twilio" }}
                  />
                ) : !summary.vault.configured ? (
                  <ErrorNotice
                    className="mt-4"
                    error={{
                      code: summary.vault.errorCode ?? "ENCRYPTION_KEY_MISSING",
                      context: "twilio",
                    }}
                  />
                ) : null}

                <details className="mt-4 rounded-[14px] bg-surface2 p-3.5 text-[13.5px] leading-relaxed text-muted">
                  <summary className="cursor-pointer select-none font-semibold text-ink">
                    Where do I find my Twilio Account SID and Auth Token?
                  </summary>
                  <ol className="mt-2 list-decimal space-y-1.5 pl-5">
                    <li>
                      Sign in (or create a free account) at{" "}
                      <a href="https://console.twilio.com" target="_blank" rel="noopener noreferrer" className="font-medium text-brand underline underline-offset-2">
                        console.twilio.com <ExternalLink className="inline h-3 w-3" aria-hidden />
                      </a>
                    </li>
                    <li>Complete Twilio&apos;s email/phone verification if prompted.</li>
                    <li>On the main Console dashboard, look under <strong>Account Info</strong>.</li>
                    <li>Copy both <strong>Account SID</strong> (starts with AC) and <strong>Auth Token</strong> and paste them below.</li>
                  </ol>
                </details>

                <form onSubmit={connectTwilio} className="mt-4 space-y-3">
                  <div>
                    <label htmlFor="onb-sid" className="block text-[13px] font-medium text-muted">
                      Twilio Account SID
                    </label>
                    <input
                      id="onb-sid"
                      required
                      autoComplete="off"
                      spellCheck={false}
                      value={accountSid}
                      onChange={(e) => setAccountSid(e.target.value)}
                      placeholder="ACxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx"
                      className="mt-1 min-h-[48px] w-full rounded-[14px] bg-surface2 px-4 font-mono text-[15px] text-ink outline-none focus-visible:ring-2 focus-visible:ring-brand"
                    />
                  </div>
                  <div>
                    <label htmlFor="onb-token" className="block text-[13px] font-medium text-muted">
                      Twilio Auth Token
                    </label>
                    <input
                      id="onb-token"
                      required
                      type="password"
                      autoComplete="off"
                      value={authToken}
                      onChange={(e) => setAuthToken(e.target.value)}
                      placeholder="Paste your Auth Token"
                      className="mt-1 min-h-[48px] w-full rounded-[14px] bg-surface2 px-4 text-[15px] text-ink outline-none focus-visible:ring-2 focus-visible:ring-brand"
                    />
                    <p className="mt-1 text-[12px] text-faint">
                      Encrypted immediately inside your database and never shown again or sent back to your browser.
                    </p>
                  </div>
                  <button
                    type="submit"
                    disabled={busy || !summary.vault.configured}
                    className="ios-press flex h-[50px] w-full items-center justify-center gap-2 rounded-[16px] bg-brand text-[16px] font-semibold text-white disabled:opacity-50"
                  >
                    {busy ? "Checking with Twilio…" : "Verify & continue"}
                    <ArrowRight className="h-4 w-4" aria-hidden />
                  </button>
                </form>
              </>
            )}
          </section>
        ) : null}

        {step === "number" ? (
          <section className="rounded-[22px] bg-surface p-5">
            <h2 className="text-[18px] font-semibold text-ink">2. Select your business phone number</h2>
            <p className="mt-1.5 text-[14.5px] leading-relaxed text-muted">
              Pick an existing number from your Twilio account. This app never buys, transfers, or deletes phone numbers.
            </p>
            {warnings.length > 0 ? (
              <div className="mt-3 rounded-[14px] border border-amber-500/25 bg-amber-500/10 p-3 text-[13px] text-ink">
                {warnings.map((w, i) => <p key={i}>{w}</p>)}
              </div>
            ) : null}

            {busy && !numbersLoaded ? (
              <p role="status" className="mt-5 text-[14px] text-muted">Looking up numbers in your Twilio account…</p>
            ) : numbers.length === 0 ? (
              <div className="mt-4 rounded-[16px] bg-surface2 p-4 text-[14px] text-muted">
                <p className="font-semibold text-ink">No phone numbers found on this Twilio account yet.</p>
                <p className="mt-1">
                  Open{" "}
                  <a
                    href="https://console.twilio.com/us1/develop/phone-numbers/manage/incoming"
                    target="_blank"
                    rel="noopener noreferrer"
                    className="font-medium text-brand underline underline-offset-2"
                  >
                    Twilio Phone Numbers <ExternalLink className="inline h-3 w-3" aria-hidden />
                  </a>{" "}
                  to get a number, then refresh this list.
                </p>
                <button
                  type="button"
                  onClick={() => void loadNumbers()}
                  className="ios-press mt-3 inline-flex min-h-[40px] items-center rounded-full bg-surface px-4 text-[13.5px] font-semibold text-ink ring-1 ring-hairline"
                >
                  Refresh number list
                </button>
              </div>
            ) : (
              <div className="mt-4 space-y-2" role="radiogroup" aria-label="Twilio phone numbers">
                {numbers.map((num) => {
                  const disabled = num.assignedToOtherWorkspace;
                  const checked = selectedSid === num.sid;
                  return (
                    <label
                      key={num.sid}
                      className={`flex cursor-pointer items-start gap-3 rounded-[16px] border p-3.5 transition-colors ${
                        checked ? "border-brand bg-brand-soft" : "border-hairline bg-surface2/60"
                      } ${disabled ? "cursor-not-allowed opacity-55" : ""}`}
                    >
                      <input
                        type="radio"
                        name="twilio-number"
                        className="mt-1 h-4 w-4 accent-[var(--brand)]"
                        checked={checked}
                        disabled={disabled}
                        onChange={() => setSelectedSid(num.sid)}
                      />
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-baseline justify-between gap-2">
                          <span className="text-[16px] font-semibold tabular-nums text-ink">
                            {formatPhoneDisplay(num.phoneNumber)}
                          </span>
                          <span className="text-[12px] font-medium text-muted">
                            {num.country ? `${num.country} · ` : ""}
                            {[num.sms ? "Texts" : null, num.mms ? "Pictures" : null, num.voice ? "Calls" : null].filter(Boolean).join(", ") || "No features listed"}
                          </span>
                        </div>
                        {num.friendlyName && num.friendlyName !== num.phoneNumber ? (
                          <p className="text-[12.5px] text-muted">{num.friendlyName}</p>
                        ) : null}
                        {num.assignedToOtherWorkspace ? (
                          <p className="mt-1 text-[12px] font-medium text-danger">Already used by another workspace in this app.</p>
                        ) : num.assignedToCurrentWorkspace ? (
                          <p className="mt-1 text-[12px] font-medium text-success">Already assigned to this business.</p>
                        ) : null}
                        {num.hasExternalVoice || num.hasExternalSms ? (
                          <p className="mt-1 flex items-center gap-1 text-[12px] text-amber-700 dark:text-amber-400">
                            <AlertTriangle className="h-3.5 w-3.5 shrink-0" aria-hidden />
                            Currently connected to another {num.looksLikeStudioFlow ? "Twilio Studio Flow" : "service"} — we&apos;ll ask before changing anything.
                          </p>
                        ) : null}
                      </div>
                    </label>
                  );
                })}
              </div>
            )}

            <div className="mt-5 flex gap-2">
              <button
                type="button"
                onClick={() => setStep("twilio")}
                className="ios-press inline-flex h-[48px] items-center justify-center gap-1.5 rounded-[14px] bg-surface2 px-4 text-[15px] font-semibold text-ink"
              >
                <ArrowLeft className="h-4 w-4" aria-hidden />
                Back
              </button>
              <button
                type="button"
                disabled={!selectedSid}
                onClick={() => {
                  void saveProgress("capabilities");
                  setStep("capabilities");
                }}
                className="ios-press inline-flex h-[48px] flex-1 items-center justify-center gap-1.5 rounded-[14px] bg-brand text-[15px] font-semibold text-white disabled:opacity-50"
              >
                Continue
                <ArrowRight className="h-4 w-4" aria-hidden />
              </button>
            </div>
          </section>
        ) : null}

        {step === "capabilities" ? (
          <section className="rounded-[22px] bg-surface p-5">
            <h2 className="text-[18px] font-semibold text-ink">3. Choose what this number should do</h2>
            <p className="mt-1.5 text-[14.5px] leading-relaxed text-muted">
              Start simple — you can turn on more features later. Messaging-only setups don&apos;t create any calling resources.
            </p>

            <div className="mt-4 space-y-3">
              <label className="flex cursor-pointer items-start gap-3 rounded-[16px] bg-surface2 p-3.5">
                <input type="checkbox" checked={sms} onChange={(e) => setSms(e.target.checked)} className="mt-1 h-4 w-4 accent-[var(--brand)]" />
                <div>
                  <p className="flex items-center gap-1.5 text-[15px] font-semibold text-ink">
                    <MessageSquare className="h-4 w-4 text-brand" aria-hidden /> Text messaging (SMS &amp; MMS)
                  </p>
                  <p className="text-[13px] text-muted">Send and receive customer texts together in one shared inbox.</p>
                </div>
              </label>

              <label className="flex cursor-pointer items-start gap-3 rounded-[16px] bg-surface2 p-3.5">
                <input type="checkbox" checked={outboundVoice} onChange={(e) => setOutboundVoice(e.target.checked)} className="mt-1 h-4 w-4 accent-[var(--brand)]" />
                <div>
                  <p className="flex items-center gap-1.5 text-[15px] font-semibold text-ink">
                    <Phone className="h-4 w-4 text-brand" aria-hidden /> Outbound business calling
                  </p>
                  <p className="text-[13px] text-muted">Call customers showing your business number. Creates a Standard Voice API key and calling app in Twilio.</p>
                </div>
              </label>

              <div className="rounded-[16px] bg-surface2 p-3.5">
                <p className="text-[15px] font-semibold text-ink">How should incoming calls be handled?</p>
                <div className="mt-2 space-y-2">
                  <label className="flex cursor-pointer items-start gap-2.5 text-[13.5px]">
                    <input type="radio" name="voice-mode" checked={voiceAnswerMode === "none"} onChange={() => setVoiceAnswerMode("none")} className="mt-1 accent-[var(--brand)]" />
                    <span><strong>Don&apos;t change incoming calls</strong> — leave your current phone setup untouched.</span>
                  </label>
                  <label className="flex cursor-pointer items-start gap-2.5 text-[13.5px]">
                    <input type="radio" name="voice-mode" checked={voiceAnswerMode === "external_receptionist"} onChange={() => setVoiceAnswerMode("external_receptionist")} className="mt-1 accent-[var(--brand)]" />
                    <span><strong>Keep my outside receptionist</strong> — your existing answering system stays in charge.</span>
                  </label>
                  <label className="flex cursor-pointer items-start gap-2.5 text-[13.5px]">
                    <input type="radio" name="voice-mode" checked={voiceAnswerMode === "in_app"} onChange={() => setVoiceAnswerMode("in_app")} className="mt-1 accent-[var(--brand)]" />
                    <span><strong>Ring my team in the browser</strong> — updates your number&apos;s incoming call setting in Twilio.</span>
                  </label>
                </div>
              </div>

              <label className="flex cursor-pointer items-start gap-3 rounded-[16px] border border-hairline p-3.5">
                <input type="checkbox" checked={enableLiveSendNow} onChange={(e) => setEnableLiveSendNow(e.target.checked)} className="mt-1 h-4 w-4 accent-[var(--brand)]" />
                <div>
                  <p className="text-[14px] font-semibold text-ink">Turn on live texting right away (optional)</p>
                  <p className="text-[12.5px] text-muted">Leave unchecked to test safely first. When checked, outbound texts are sent for real and Twilio charges apply.</p>
                </div>
              </label>
            </div>

            <div className="mt-5 flex gap-2">
              <button
                type="button"
                onClick={() => setStep("number")}
                className="ios-press inline-flex h-[48px] items-center justify-center gap-1.5 rounded-[14px] bg-surface2 px-4 text-[15px] font-semibold text-ink"
              >
                <ArrowLeft className="h-4 w-4" aria-hidden />
                Back
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={() => void generatePlan()}
                className="ios-press inline-flex h-[48px] flex-1 items-center justify-center gap-1.5 rounded-[14px] bg-brand text-[15px] font-semibold text-white disabled:opacity-50"
              >
                {busy ? "Building plan…" : "Preview changes"}
                <ArrowRight className="h-4 w-4" aria-hidden />
              </button>
            </div>
          </section>
        ) : null}

        {step === "review" && plan ? (
          <section className="rounded-[22px] bg-surface p-5">
            <h2 className="text-[18px] font-semibold text-ink">4. Review &amp; approve changes</h2>
            <p className="mt-1.5 text-[14.5px] text-muted">
              Nothing in Twilio changes until you approve this plan. We save your previous routing first so you can undo later.
            </p>

            <div className="mt-4 rounded-[14px] bg-surface2 p-3.5 text-[13.5px]">
              <p><strong>Account:</strong> {plan.accountSidMasked}</p>
              <p><strong>Number:</strong> <span className="tabular-nums">{formatPhoneDisplay(plan.phoneNumber)}</span></p>
            </div>

            {plan.proposedChanges.length > 0 ? (
              <div className="mt-4">
                <h3 className="text-[13px] font-semibold tracking-wide text-muted uppercase">Webhook updates</h3>
                <ul className="mt-2 space-y-2">
                  {plan.proposedChanges.map((change) => (
                    <li key={change.field} className="rounded-[14px] border border-hairline p-3 text-[13.5px]">
                      <p className="font-semibold text-ink">{change.field}</p>
                      <p className="mt-0.5 break-all text-muted">From: {change.from}</p>
                      <p className="break-all text-ink">To: {change.to}</p>
                    </li>
                  ))}
                </ul>
              </div>
            ) : null}

            {plan.resourcesToCreate.length > 0 ? (
              <div className="mt-4">
                <h3 className="text-[13px] font-semibold tracking-wide text-muted uppercase">New Twilio items to create</h3>
                <ul className="mt-2 space-y-1.5 text-[13.5px]">
                  {plan.resourcesToCreate.map((r) => (
                    <li key={r.kind} className="rounded-[12px] bg-surface2 px-3 py-2">
                      <span className="font-semibold text-ink">{r.kind}:</span>{" "}
                      <span className="text-muted">{r.reason}</span>
                    </li>
                  ))}
                </ul>
              </div>
            ) : null}

            {plan.conflicts.length > 0 ? (
              <div className="mt-4 space-y-2">
                <h3 className="text-[13px] font-semibold tracking-wide text-amber-700 dark:text-amber-400 uppercase">Conflicts to confirm</h3>
                {plan.conflicts.map((conflict) => (
                  <label key={conflict.id} className="flex cursor-pointer items-start gap-2.5 rounded-[14px] border border-amber-500/30 bg-amber-500/10 p-3 text-[13.5px]">
                    <input
                      type="checkbox"
                      checked={ackConflicts.includes(conflict.id)}
                      onChange={(e) => {
                        setAckConflicts((prev) =>
                          e.target.checked ? [...prev, conflict.id] : prev.filter((id) => id !== conflict.id),
                        );
                      }}
                      className="mt-1 h-4 w-4 accent-[var(--brand)]"
                    />
                    <span>
                      <strong className="block text-ink">{conflict.title}</strong>
                      <span className="text-muted">{conflict.detail}</span>
                    </span>
                  </label>
                ))}
              </div>
            ) : null}

            <ul className="mt-4 space-y-1 rounded-[14px] bg-surface2 p-3 text-[12.5px] leading-snug text-muted">
              {plan.warnings.map((w, i) => <li key={i}>• {w}</li>)}
            </ul>

            {applyResult && applyResult.status === "partial_failure" ? (
              <div className="mt-4 rounded-[14px] border border-danger/30 bg-danger/8 p-3.5 text-[13.5px]">
                <p className="font-semibold text-danger">Setup only partly finished</p>
                <p className="mt-1 text-ink">{applyResult.errorSummary}</p>
                {applyResult.recoveryHint ? <p className="mt-1 text-muted">{applyResult.recoveryHint}</p> : null}
              </div>
            ) : null}

            <label className="mt-4 flex cursor-pointer items-start gap-2.5 text-[13.5px] text-ink">
              <input type="checkbox" checked={confirmed} onChange={(e) => setConfirmed(e.target.checked)} className="mt-0.5 h-4 w-4 accent-[var(--brand)]" />
              <span>I reviewed these changes and want Business Phone Inbox to update this Twilio number.</span>
            </label>

            <div className="mt-5 flex gap-2">
              <button
                type="button"
                onClick={() => setStep("capabilities")}
                className="ios-press inline-flex h-[48px] items-center justify-center gap-1.5 rounded-[14px] bg-surface2 px-4 text-[15px] font-semibold text-ink"
              >
                <ArrowLeft className="h-4 w-4" aria-hidden />
                Back
              </button>
              <button
                type="button"
                disabled={busy || !confirmed || !allConflictsAcked}
                onClick={() => void applyPlan()}
                className="ios-press inline-flex h-[48px] flex-1 items-center justify-center gap-1.5 rounded-[14px] bg-brand text-[15px] font-semibold text-white disabled:opacity-50"
              >
                <ShieldCheck className="h-4 w-4" aria-hidden />
                {busy ? "Applying…" : "Approve & apply"}
              </button>
            </div>
          </section>
        ) : null}

        {step === "verify" ? (
          <section className="rounded-[22px] bg-surface p-5">
            <div className="flex items-center gap-2.5">
              <CheckCircle2 className="h-7 w-7 text-success" aria-hidden />
              <div>
                <h2 className="text-[18px] font-semibold text-ink">5. Verify your connection</h2>
                <p className="text-[13.5px] text-muted">
                  Run a quick live check or send one test text to your own phone before inviting your team.
                </p>
              </div>
            </div>

            <div className="mt-4">
              <DiagnosticsPanel businessSlug={businessSlug} compact />
            </div>

            <div className="mt-5 flex flex-col gap-2 sm:flex-row">
              <button
                type="button"
                onClick={() => void finishOnboarding()}
                className="ios-press inline-flex h-[50px] flex-1 items-center justify-center gap-2 rounded-[16px] bg-brand text-[16px] font-semibold text-white"
              >
                Enter my inbox
                <ArrowRight className="h-4 w-4" aria-hidden />
              </button>
              <Link
                href={workspacePath(businessSlug, "/settings")}
                onClick={() => void saveProgress("completed")}
                className="ios-press inline-flex h-[50px] items-center justify-center gap-2 rounded-[16px] bg-surface2 px-5 text-[15px] font-semibold text-ink"
              >
                <Users className="h-4 w-4" aria-hidden />
                Invite team
              </Link>
            </div>
          </section>
        ) : null}
      </div>

      <AdminReauthPrompt
        open={reauthAction !== null}
        onCancel={() => setReauthAction(null)}
        onSuccess={() => {
          const fn = reauthAction;
          setReauthAction(null);
          fn?.();
        }}
      />
    </div>
  );
}
