"use client";

import { useCallback, useEffect, useState } from "react";
import { CheckCircle2, Circle, Info, PhoneCall, Plus, RefreshCw } from "lucide-react";
import { api, ApiError } from "@/lib/client/api";

type Step = { key: string; label: string; state: "done" | "todo" | "info"; detail: string };
type AccountNumber = { sid: string; phoneNumber: string; friendlyName: string | null; sms: boolean; voice: boolean; mms: boolean };
type Status = {
  credentialsConfigured: boolean;
  liveSendEnabled: boolean;
  voiceEnabled: boolean;
  voiceMode: string;
  numbers: Array<{ phoneE164: string; isPrimary: boolean; smsEnabled: boolean; voiceEnabled: boolean; messagingWebhook: string }>;
  steps: Step[];
  accountError: string | null;
  accountNumbers: AccountNumber[];
  accountNumbersError: string | null;
};

/**
 * Non-technical Twilio connection checklist for Settings.
 * Read-only against Twilio: this panel never changes provider routing.
 * Adding a number here records it in this business only.
 */
export function TwilioConnectionCard({ businessSlug }: { businessSlug: string }) {
  const [status, setStatus] = useState<Status | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [adding, setAdding] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const data = await api<Status>(`/api/business/twilio-status?business=${businessSlug}`);
      setStatus(data);
      setError(null);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Connection status could not be loaded.");
    }
  }, [businessSlug]);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      void load();
    }, 0);
    return () => window.clearTimeout(timer);
  }, [load]);

  async function addNumber(number: AccountNumber) {
    setAdding(number.phoneNumber);
    setNotice(null);
    try {
      await api(`/api/business/settings?business=${businessSlug}`, {
        method: "POST",
        body: JSON.stringify({
          phoneE164: number.phoneNumber,
          twilioPhoneNumberSid: number.sid,
          smsEnabled: number.sms,
          voiceEnabled: number.voice,
        }),
      });
      setNotice(`${number.phoneNumber} added to this business. Next, point its messaging webhook to this app (step 3).`);
      await load();
    } catch (err) {
      setNotice(err instanceof ApiError ? err.message : "That number could not be added.");
    } finally {
      setAdding(null);
    }
  }

  return (
    <section aria-label="Phone connection" className="mt-2">
        <p className="px-4 py-2 text-sm text-muted">Keep your Twilio keys private. Check fees and registration rules. Get any required permission for texts and recordings. · <a className="underline underline-offset-2" href="/legal.html" target="_blank" rel="noopener">Legal &amp; About</a></p>
      <div className="flex items-center justify-between px-4 pb-1.5 pt-5">
        <h2 className="text-[13px] font-medium uppercase tracking-[0.04em] text-muted">Phone connection</h2>
        <button
          type="button"
          onClick={() => void load()}
          aria-label="Refresh connection status"
          className="ios-press flex h-8 w-8 items-center justify-center rounded-full text-brand"
        >
          <RefreshCw className="h-4 w-4" aria-hidden />
        </button>
      </div>
      <div className="overflow-hidden rounded-[18px] bg-surface p-4">
        <p className="flex items-start gap-2 text-[14px] leading-snug text-muted">
          <PhoneCall className="mt-0.5 h-4 w-4 shrink-0 text-brand" aria-hidden />
          <span>Connect your Twilio account so this business can text and call. Nothing here changes how your numbers are routed in Twilio.</span>
        </p>

        {error ? (
          <p role="alert" className="mt-3 rounded-[12px] bg-surface2 px-3 py-2 text-[13px] leading-snug text-danger">{error}</p>
        ) : !status ? (
          <p role="status" className="mt-3 text-[13px] text-muted">Checking your phone connection…</p>
        ) : (
          <>
            <ol className="mt-3 space-y-3">
              {status.steps.map((step) => (
                <li key={step.key} className="flex gap-2.5">
                  {step.state === "done" ? (
                    <CheckCircle2 className="mt-0.5 h-5 w-5 shrink-0 text-success" aria-hidden />
                  ) : step.state === "todo" ? (
                    <Circle className="mt-0.5 h-5 w-5 shrink-0 text-warning" aria-hidden />
                  ) : (
                    <Info className="mt-0.5 h-5 w-5 shrink-0 text-faint" aria-hidden />
                  )}
                  <div>
                    <p className="text-[15px] font-medium text-ink">{step.label}</p>
                    <p className="text-[13px] leading-snug text-muted">{step.detail}</p>
                  </div>
                </li>
              ))}
            </ol>

            {status.accountError ? (
              <p role="alert" className="mt-3 rounded-[12px] bg-surface2 px-3 py-2 text-[13px] leading-snug text-danger">{status.accountError}</p>
            ) : null}

            {status.credentialsConfigured ? (
              <div className="mt-4 border-t border-hairline pt-3">
                <h3 className="text-[15px] font-medium text-ink">Numbers on your Twilio account</h3>
                {status.accountNumbersError ? (
                  <p role="alert" className="mt-2 text-[13px] leading-snug text-danger">{status.accountNumbersError}</p>
                ) : status.accountNumbers.length === 0 ? (
                  <p className="mt-1 text-[13px] leading-snug text-muted">No numbers found. Buy or port a number in Twilio Console first, then refresh.</p>
                ) : (
                  <ul className="mt-2 divide-y divide-hairline">
                    {status.accountNumbers.map((number) => {
                      const added = status.numbers.some((n) => n.phoneE164 === number.phoneNumber);
                      return (
                        <li key={number.sid} className="flex items-center justify-between gap-3 py-2.5">
                          <div className="min-w-0">
                            <p className="truncate text-[15px] font-medium text-ink">{number.phoneNumber}</p>
                            <p className="text-[12px] text-muted">
                              {[number.sms ? "texts" : null, number.mms ? "pictures" : null, number.voice ? "calls" : null].filter(Boolean).join(" · ") || "No capabilities reported"}
                            </p>
                          </div>
                          {added ? (
                            <span className="flex shrink-0 items-center gap-1 text-[13px] font-medium text-success">
                              <CheckCircle2 className="h-4 w-4" aria-hidden /> Added
                            </span>
                          ) : (
                            <button
                              type="button"
                              disabled={adding === number.phoneNumber}
                              onClick={() => void addNumber(number)}
                              className="ios-press flex h-[38px] shrink-0 items-center gap-1 rounded-full bg-brand px-3.5 text-[14px] font-semibold text-white disabled:opacity-60"
                            >
                              <Plus className="h-4 w-4" aria-hidden />
                              {adding === number.phoneNumber ? "Adding…" : "Add"}
                            </button>
                          )}
                        </li>
                      );
                    })}
                  </ul>
                )}
              </div>
            ) : null}

            {notice ? (
              <p role="status" className="mt-3 rounded-[12px] bg-surface2 px-3 py-2 text-[13px] leading-snug text-muted">{notice}</p>
            ) : null}
          </>
        )}
      </div>
    </section>
  );
}
