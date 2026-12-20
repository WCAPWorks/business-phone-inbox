"use client";

import { useCallback, useEffect, useState } from "react";
import {
  AlertCircle,
  AlertTriangle,
  CheckCircle2,
  ClipboardCopy,
  HelpCircle,
  RefreshCw,
  Send,
  ShieldCheck,
  XCircle,
} from "lucide-react";
import { api, ApiError } from "@/lib/client/api";
import { withBusiness } from "@/lib/business/paths";
import { ErrorNotice } from "@/components/ui/error-notice";
import { AdminReauthPrompt } from "@/components/settings/admin-reauth-prompt";

type DiagnosticState =
  | "connected"
  | "action_required"
  | "not_configured"
  | "restricted"
  | "unavailable"
  | "not_verified";

type DiagnosticCheck = {
  id: string;
  label: string;
  state: DiagnosticState;
  summary: string;
  action: string | null;
  lastCheckedAt: string;
  live: boolean;
};

type DiagnosticsData = {
  mode: "live" | "cached";
  lastVerifiedAt: string | null;
  source: "env" | "app" | "unconfigured";
  configurationValid: boolean;
  endToEndDeliveryVerified: boolean;
  checks: DiagnosticCheck[];
  worker: { lastSeenAt: string | null; status: DiagnosticState };
};

const STATE_META: Record<DiagnosticState, { label: string; tone: string; Icon: typeof CheckCircle2 }> = {
  connected: { label: "Connected", tone: "text-success", Icon: CheckCircle2 },
  action_required: { label: "Action required", tone: "text-amber-600 dark:text-amber-400", Icon: AlertTriangle },
  restricted: { label: "Restricted", tone: "text-amber-600 dark:text-amber-400", Icon: AlertTriangle },
  not_configured: { label: "Not configured", tone: "text-muted", Icon: HelpCircle },
  unavailable: { label: "Unavailable", tone: "text-danger", Icon: XCircle },
  not_verified: { label: "Not verified", tone: "text-muted", Icon: AlertCircle },
};

export function DiagnosticsPanel({
  businessSlug,
  compact = false,
}: {
  businessSlug: string;
  compact?: boolean;
}) {
  const [data, setData] = useState<DiagnosticsData | null>(null);
  const [loading, setLoading] = useState(true);
  const [checkingLive, setCheckingLive] = useState(false);
  const [error, setError] = useState<{ message: string; code?: string; status?: number } | null>(null);
  const [testNotice, setTestNotice] = useState<{ ok: boolean; text: string } | null>(null);
  const [testPhone, setTestPhone] = useState("");
  const [confirmCharges, setConfirmCharges] = useState(false);
  const [testing, setTesting] = useState(false);
  const [copied, setCopied] = useState(false);
  const [reauthOpen, setReauthOpen] = useState(false);

  const load = useCallback(async (live: boolean) => {
    if (live) setCheckingLive(true);
    else setLoading(true);
    setError(null);
    try {
      const result = await api<DiagnosticsData>(
        withBusiness(businessSlug, `/api/business/telecom/diagnostics${live ? "?live=1" : ""}`),
      );
      setData(result);
    } catch (err) {
      setError({
        message: err instanceof ApiError ? err.message : "Could not load diagnostics.",
        code: err instanceof ApiError ? err.code : undefined,
        status: err instanceof ApiError ? err.status : undefined,
      });
    } finally {
      setLoading(false);
      setCheckingLive(false);
    }
  }, [businessSlug]);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      void load(false);
    }, 0);
    return () => window.clearTimeout(timer);
  }, [load]);

  async function runTest(test: "synthetic_webhook" | "test_voice_check" | "test_sms") {
    setTesting(true);
    setTestNotice(null);
    try {
      const result = await api<{ ok: boolean; message: string }>(
        withBusiness(businessSlug, "/api/business/telecom/test"),
        {
          method: "POST",
          body: JSON.stringify(
            test === "test_sms"
              ? { test, destination: testPhone.trim(), confirmCharges }
              : { test },
          ),
        },
      );
      setTestNotice({ ok: result.ok, text: result.message });
    } catch (err) {
      if (err instanceof ApiError && err.status === 428) {
        setReauthOpen(true);
        return;
      }
      setTestNotice({
        ok: false,
        text: err instanceof ApiError ? err.message : "That test could not run.",
      });
    } finally {
      setTesting(false);
    }
  }

  async function copyReport() {
    try {
      const res = await api<{ report: Record<string, unknown> }>(
        withBusiness(businessSlug, "/api/business/telecom/diagnostics?format=report"),
      );
      await navigator.clipboard.writeText(JSON.stringify(res.report, null, 2));
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2000);
    } catch {
      setTestNotice({ ok: false, text: "Could not copy the report to your clipboard." });
    }
  }

  return (
    <div className={compact ? "" : "mt-4 rounded-[18px] bg-surface p-4"}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h3 className="text-[15px] font-semibold text-ink">Connection diagnostics</h3>
          {data ? (
            <p className="text-[12.5px] text-muted">
              {data.mode === "live" ? "Live check" : "Saved status"}
              {data.lastVerifiedAt ? ` · Last live check ${new Date(data.lastVerifiedAt).toLocaleString()}` : " · Not live-checked yet"}
            </p>
          ) : null}
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => void copyReport()}
            className="ios-press inline-flex min-h-[36px] items-center gap-1.5 rounded-full bg-surface2 px-3 text-[12.5px] font-semibold text-ink"
          >
            <ClipboardCopy className="h-3.5 w-3.5" aria-hidden />
            {copied ? "Copied" : "Copy report"}
          </button>
          <button
            type="button"
            onClick={() => void load(true)}
            disabled={checkingLive}
            className="ios-press inline-flex min-h-[36px] items-center gap-1.5 rounded-full bg-brand px-3.5 text-[12.5px] font-semibold text-white disabled:opacity-60"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${checkingLive ? "animate-spin" : ""}`} aria-hidden />
            {checkingLive ? "Checking…" : "Run live check"}
          </button>
        </div>
      </div>

      {error ? <ErrorNotice className="mt-3" error={{ ...error, context: "twilio" }} onRetry={() => void load(false)} /> : null}

      {loading && !data ? (
        <p role="status" className="mt-3 text-[14px] text-muted">Checking connection health…</p>
      ) : data ? (
        <>
          <div className="mt-3 grid grid-cols-1 gap-2 sm:grid-cols-2">
            <div className="rounded-[14px] bg-surface2 px-3 py-2.5">
              <p className="text-[11.5px] font-semibold tracking-wide text-muted uppercase">Settings check</p>
              <p className={`mt-0.5 text-[14px] font-semibold ${data.configurationValid ? "text-success" : "text-ink"}`}>
                {data.configurationValid ? "Ready" : "Needs attention"}
              </p>
            </div>
            <div className="rounded-[14px] bg-surface2 px-3 py-2.5">
              <p className="text-[11.5px] font-semibold tracking-wide text-muted uppercase">Real delivery check</p>
              <p className={`mt-0.5 text-[14px] font-semibold ${data.endToEndDeliveryVerified ? "text-success" : "text-muted"}`}>
                {data.endToEndDeliveryVerified ? "Confirmed by real text" : "Not verified yet"}
              </p>
            </div>
          </div>

          <ul className="mt-3 divide-y divide-hairline">
            {data.checks.map((check) => {
              const meta = STATE_META[check.state];
              const Icon = meta.Icon;
              return (
                <li key={check.id} className="flex items-start gap-2.5 py-2.5">
                  <Icon className={`mt-0.5 h-4 w-4 shrink-0 ${meta.tone}`} aria-hidden />
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-baseline justify-between gap-2">
                      <p className="text-[14px] font-medium text-ink">{check.label}</p>
                      <span className={`text-[12px] font-semibold ${meta.tone}`}>{meta.label}</span>
                    </div>
                    <p className="mt-0.5 text-[13px] leading-snug text-muted">{check.summary}</p>
                    {check.action ? (
                      <p className="mt-0.5 text-[12.5px] leading-snug text-ink/85">{check.action}</p>
                    ) : null}
                  </div>
                </li>
              );
            })}
          </ul>

          <details className="mt-3 rounded-[14px] bg-surface2 p-3">
            <summary className="cursor-pointer select-none text-[14px] font-semibold text-ink">
              Test your connection
            </summary>
            <div className="mt-3 space-y-3">
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  disabled={testing}
                  onClick={() => void runTest("synthetic_webhook")}
                  className="ios-press inline-flex min-h-[38px] items-center gap-1.5 rounded-full bg-surface px-3.5 text-[13px] font-semibold text-ink ring-1 ring-hairline disabled:opacity-60"
                >
                  <ShieldCheck className="h-4 w-4 text-brand" aria-hidden />
                  Check webhook security ($0)
                </button>
                <button
                  type="button"
                  disabled={testing}
                  onClick={() => void runTest("test_voice_check")}
                  className="ios-press inline-flex min-h-[38px] items-center gap-1.5 rounded-full bg-surface px-3.5 text-[13px] font-semibold text-ink ring-1 ring-hairline disabled:opacity-60"
                >
                  Check voice setup ($0)
                </button>
              </div>

              <div className="border-t border-hairline pt-3">
                <p className="text-[13px] font-semibold text-ink">Send a real test text (optional)</p>
                <p className="mt-0.5 text-[12.5px] text-muted">
                  Sends one short message to your own phone through Twilio. Standard Twilio text charges apply.
                </p>
                <div className="mt-2 flex flex-col gap-2 sm:flex-row">
                  <input
                    value={testPhone}
                    onChange={(e) => setTestPhone(e.target.value)}
                    placeholder="+1 555 010 0000"
                    inputMode="tel"
                    aria-label="Your mobile number for test text"
                    className="min-h-[42px] flex-1 rounded-[12px] bg-surface px-3.5 text-[15px] text-ink outline-none ring-1 ring-hairline focus-visible:ring-2 focus-visible:ring-brand"
                  />
                  <button
                    type="button"
                    disabled={testing || !testPhone.trim() || !confirmCharges}
                    onClick={() => void runTest("test_sms")}
                    className="ios-press inline-flex min-h-[42px] shrink-0 items-center justify-center gap-1.5 rounded-[12px] bg-brand px-4 text-[13.5px] font-semibold text-white disabled:opacity-50"
                  >
                    <Send className="h-3.5 w-3.5" aria-hidden />
                    Send test text
                  </button>
                </div>
                <label className="mt-2 flex items-start gap-2 text-[12.5px] text-muted">
                  <input
                    type="checkbox"
                    checked={confirmCharges}
                    onChange={(e) => setConfirmCharges(e.target.checked)}
                    className="mt-0.5 h-4 w-4 accent-[var(--brand)]"
                  />
                  I understand this sends a real message and Twilio charges may apply.
                </label>
              </div>

              {testNotice ? (
                <p
                  role="status"
                  className={`rounded-[12px] px-3 py-2 text-[13px] font-medium ${
                    testNotice.ok ? "bg-success/12 text-success" : "bg-danger/10 text-danger"
                  }`}
                >
                  {testNotice.text}
                </p>
              ) : null}
            </div>
          </details>
        </>
      ) : null}

      <AdminReauthPrompt
        open={reauthOpen}
        onCancel={() => setReauthOpen(false)}
        onSuccess={() => {
          setReauthOpen(false);
          void runTest("test_sms");
        }}
      />
    </div>
  );
}
