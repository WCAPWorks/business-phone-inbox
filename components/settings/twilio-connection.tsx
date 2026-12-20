"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { ArrowRight, Lock, PhoneCall, RotateCcw, Server } from "lucide-react";
import { api, ApiError } from "@/lib/client/api";
import { withBusiness, workspacePath } from "@/lib/business/paths";
import { ErrorNotice } from "@/components/ui/error-notice";
import { DiagnosticsPanel } from "@/components/settings/diagnostics-panel";
import { AdminReauthPrompt } from "@/components/settings/admin-reauth-prompt";

type ConfigSummary = {
  source: "env" | "app" | "unconfigured";
  credentialsConfigured: boolean;
  voiceConfigured: boolean;
  accountSidMasked: string | null;
  accountType: string | null;
  accountStatus: string | null;
  liveSendEnabled: boolean;
  voiceEnabled: boolean;
  vault: { configured: boolean; keyVersion: number | null; errorCode: string | null };
  vaultError: { code: string; message: string } | null;
};

type SnapshotRow = {
  id: string;
  phoneE164: string;
  status: string;
  createdAt: string;
};

const SOURCE_LABEL = {
  app: "Saved in app (encrypted)",
  env: "Managed by your host",
  unconfigured: "Not connected yet",
};

/**
 * Settings → Phone connection card. Shows configuration source clearly,
 * links to the guided setup wizard, hosts the Diagnostics Centre, and lets
 * administrators safely restore app-applied webhook changes.
 */
export function TwilioConnectionCard({ businessSlug }: { businessSlug: string }) {
  const [summary, setSummary] = useState<ConfigSummary | null>(null);
  const [snapshots, setSnapshots] = useState<SnapshotRow[]>([]);
  const [error, setError] = useState<{ message: string; code?: string; status?: number } | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [reauthAction, setReauthAction] = useState<(() => void) | null>(null);

  const load = useCallback(async () => {
    try {
      const data = await api<{ summary: ConfigSummary; snapshots: SnapshotRow[] }>(
        withBusiness(businessSlug, "/api/business/telecom/config"),
      );
      setSummary(data.summary);
      setSnapshots(data.snapshots);
      setError(null);
    } catch (err) {
      setError({
        message: err instanceof ApiError ? err.message : "Could not load phone connection settings.",
        code: err instanceof ApiError ? err.code : undefined,
        status: err instanceof ApiError ? err.status : undefined,
      });
    }
  }, [businessSlug]);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      void load();
    }, 0);
    return () => window.clearTimeout(timer);
  }, [load]);

  async function toggleFlag(flag: "liveSendEnabled" | "voiceEnabled", value: boolean) {
    setBusy(true);
    setNotice(null);
    setError(null);
    try {
      await api(withBusiness(businessSlug, "/api/business/telecom/config"), {
        method: "PUT",
        body: JSON.stringify({ [flag]: value }),
      });
      setNotice(
        flag === "liveSendEnabled"
          ? value
            ? "Live texting is now on. Twilio charges apply per text."
            : "Live texting is now off. Texts stay inside this app."
          : value
            ? "Phone calling is now on."
            : "Phone calling is now off.",
      );
      await load();
    } catch (err) {
      if (err instanceof ApiError && err.status === 428) {
        setReauthAction(() => () => void toggleFlag(flag, value));
        return;
      }
      setError({
        message: err instanceof ApiError ? err.message : "Could not update that switch.",
        code: err instanceof ApiError ? err.code : undefined,
        status: err instanceof ApiError ? err.status : undefined,
      });
    } finally {
      setBusy(false);
    }
  }

  async function rollback(snapshotId: string) {
    setBusy(true);
    setNotice(null);
    setError(null);
    try {
      const result = await api<{ restoredFields: string[]; skippedFields: string[] }>(
        withBusiness(businessSlug, "/api/business/telecom/rollback"),
        { method: "POST", body: JSON.stringify({ snapshotId }) },
      );
      const parts: string[] = [];
      if (result.restoredFields.length) parts.push(`Restored: ${result.restoredFields.join(", ")}.`);
      if (result.skippedFields.length) parts.push(`Kept outside changes: ${result.skippedFields.join(", ")}.`);
      setNotice(parts.join(" ") || "Nothing needed to be restored.");
      await load();
    } catch (err) {
      if (err instanceof ApiError && err.status === 428) {
        setReauthAction(() => () => void rollback(snapshotId));
        return;
      }
      setError({
        message: err instanceof ApiError ? err.message : "Could not restore previous settings.",
        code: err instanceof ApiError ? err.code : undefined,
        status: err instanceof ApiError ? err.status : undefined,
      });
    } finally {
      setBusy(false);
    }
  }

  return (
    <section aria-label="Phone connection" className="mt-2">
      <div className="flex items-center justify-between px-4 pb-1.5 pt-5">
        <h2 className="text-[13px] font-medium tracking-[0.04em] text-muted uppercase">Phone connection</h2>
        {summary ? (
          <span className="inline-flex items-center gap-1 rounded-full bg-surface2 px-2.5 py-1 text-[11.5px] font-semibold text-muted">
            {summary.source === "app" ? (
              <Lock className="h-3 w-3 text-success" aria-hidden />
            ) : summary.source === "env" ? (
              <Server className="h-3 w-3" aria-hidden />
            ) : null}
            {SOURCE_LABEL[summary.source]}
          </span>
        ) : null}
      </div>

      <div className="overflow-hidden rounded-[18px] border border-hairline bg-surface p-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <p className="flex min-w-0 flex-1 items-start gap-2 text-[14px] leading-snug text-muted">
            <PhoneCall className="mt-0.5 h-4 w-4 shrink-0 text-brand" aria-hidden />
            <span>
              {summary?.source === "env"
                ? "Your Twilio credentials are configured in your hosting dashboard (environment variables). Update keys or flags there to keep everything in sync."
                : summary?.source === "app"
                  ? `Connected to Twilio account ${summary.accountSidMasked ?? ""}${summary.accountType ? ` (${summary.accountType})` : ""}. Your credentials are encrypted inside your database.`
                  : "Connect your own Twilio account to start texting and calling. Your phone bill stays directly with Twilio."}
            </span>
          </p>
          {summary?.source !== "env" ? (
            <Link
              href={workspacePath(businessSlug, "/onboarding")}
              className="ios-press inline-flex min-h-[40px] shrink-0 items-center gap-1.5 rounded-full bg-brand px-4 text-[13.5px] font-semibold text-white"
            >
              {summary?.source === "app" ? "Re-run setup wizard" : "Start setup wizard"}
              <ArrowRight className="h-4 w-4" aria-hidden />
            </Link>
          ) : null}
        </div>

        {summary?.vaultError ? (
          <ErrorNotice
            className="mt-3"
            error={{ code: summary.vaultError.code, message: summary.vaultError.message, context: "twilio" }}
          />
        ) : null}

        {summary?.source === "app" && !summary.vaultError ? (
          <div className="mt-4 grid grid-cols-1 gap-2 border-t border-hairline pt-3 sm:grid-cols-2">
            <div className="flex items-center justify-between gap-2 rounded-[14px] bg-surface2 px-3 py-2.5">
              <div>
                <p className="text-[13.5px] font-semibold text-ink">Live texting</p>
                <p className="text-[12px] text-muted">{summary.liveSendEnabled ? "Charges apply per text" : "Safe off mode"}</p>
              </div>
              <button
                type="button"
                disabled={busy}
                onClick={() => void toggleFlag("liveSendEnabled", !summary.liveSendEnabled)}
                className={`ios-press min-h-[34px] rounded-full px-3 text-[12.5px] font-semibold disabled:opacity-50 ${
                  summary.liveSendEnabled ? "bg-brand text-white" : "bg-surface text-ink ring-1 ring-hairline"
                }`}
              >
                {summary.liveSendEnabled ? "On" : "Turn on"}
              </button>
            </div>
            <div className="flex items-center justify-between gap-2 rounded-[14px] bg-surface2 px-3 py-2.5">
              <div>
                <p className="text-[13.5px] font-semibold text-ink">Phone calling</p>
                <p className="text-[12px] text-muted">{summary.voiceEnabled ? "Calls enabled" : "Messaging only"}</p>
              </div>
              <button
                type="button"
                disabled={busy || (!summary.voiceEnabled && !summary.voiceConfigured)}
                onClick={() => void toggleFlag("voiceEnabled", !summary.voiceEnabled)}
                className={`ios-press min-h-[34px] rounded-full px-3 text-[12.5px] font-semibold disabled:opacity-50 ${
                  summary.voiceEnabled ? "bg-brand text-white" : "bg-surface text-ink ring-1 ring-hairline"
                }`}
              >
                {summary.voiceEnabled ? "On" : summary.voiceConfigured ? "Turn on" : "Setup needed"}
              </button>
            </div>
          </div>
        ) : null}

        {error ? <ErrorNotice className="mt-3" error={{ ...error, context: "twilio" }} onRetry={() => void load()} /> : null}
        {notice ? (
          <p role="status" className="mt-3 rounded-[12px] bg-brand-soft px-3 py-2 text-[13px] font-medium text-ink">
            {notice}
          </p>
        ) : null}

        {snapshots.some((s) => s.status === "applied" || s.status === "partial_failure") ? (
          <details className="mt-3 rounded-[14px] bg-surface2 p-3">
            <summary className="cursor-pointer select-none text-[13.5px] font-semibold text-ink">
              Recent setup changes &amp; restore
            </summary>
            <ul className="mt-2 divide-y divide-hairline">
              {snapshots.slice(0, 5).map((snap) => (
                <li key={snap.id} className="flex items-center justify-between gap-3 py-2">
                  <div className="min-w-0">
                    <p className="truncate text-[13.5px] font-medium text-ink tabular-nums">{snap.phoneE164}</p>
                    <p className="text-[12px] text-muted">
                      {snap.status.replace("_", " ")} · {new Date(snap.createdAt).toLocaleString()}
                    </p>
                  </div>
                  {snap.status === "applied" || snap.status === "partial_failure" ? (
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => void rollback(snap.id)}
                      className="ios-press inline-flex min-h-[34px] shrink-0 items-center gap-1 rounded-full bg-surface px-3 text-[12px] font-semibold text-ink ring-1 ring-hairline disabled:opacity-50"
                    >
                      <RotateCcw className="h-3.5 w-3.5" aria-hidden />
                      Restore previous
                    </button>
                  ) : null}
                </li>
              ))}
            </ul>
          </details>
        ) : null}
      </div>

      <DiagnosticsPanel businessSlug={businessSlug} />

      <p className="mt-2 px-4 text-[12.5px] leading-snug text-muted">
        Twilio charges apply separately for phone numbers, texts, and calls. Always keep a regular phone for emergencies.{" "}
        <a className="underline underline-offset-2" href="/legal.html" target="_blank" rel="noopener">Legal &amp; About</a>
      </p>

      <AdminReauthPrompt
        open={reauthAction !== null}
        onCancel={() => setReauthAction(null)}
        onSuccess={() => {
          const fn = reauthAction;
          setReauthAction(null);
          fn?.();
        }}
      />
    </section>
  );
}
