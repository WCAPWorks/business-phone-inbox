"use client";

import { useState } from "react";
import { ShieldCheck } from "lucide-react";
import { api, ApiError } from "@/lib/client/api";
import { ErrorNotice } from "@/components/ui/error-notice";

/**
 * Prompts the signed-in administrator to re-enter their password before
 * modifying sensitive Twilio credentials or phone routing.
 */
export function AdminReauthPrompt({
  open,
  onSuccess,
  onCancel,
}: {
  open: boolean;
  onSuccess: () => void;
  onCancel: () => void;
}) {
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<{ message: string; code?: string; status?: number } | null>(null);

  if (!open) return null;

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    if (!password) return;
    setBusy(true);
    setError(null);
    try {
      await api("/api/auth/reauthenticate", {
        method: "POST",
        body: JSON.stringify({ password }),
      });
      setPassword("");
      onSuccess();
    } catch (err) {
      setError({
        message: err instanceof ApiError ? err.message : "Could not verify your password.",
        code: err instanceof ApiError ? err.code : undefined,
        status: err instanceof ApiError ? err.status : undefined,
      });
    } finally {
      setBusy(false);
    }
  }

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Confirm your password"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4"
    >
      <form
        onSubmit={submit}
        className="w-full max-w-sm rounded-[22px] border border-hairline bg-surface p-5"
        style={{ boxShadow: "var(--float-shadow)" }}
      >
        <div className="flex items-center gap-2.5">
          <span className="flex h-9 w-9 items-center justify-center rounded-full bg-brand-soft text-brand">
            <ShieldCheck className="h-5 w-5" aria-hidden />
          </span>
          <h2 className="text-[17px] font-semibold text-ink">Confirm it&apos;s you</h2>
        </div>
        <p className="mt-2 text-[14px] leading-snug text-muted">
          Because this updates sensitive phone settings, enter your account password to unlock changes for 15 minutes.
        </p>
        <label htmlFor="reauth-password" className="mt-4 block text-[13px] font-medium text-muted">
          Your password
        </label>
        <input
          id="reauth-password"
          type="password"
          autoComplete="current-password"
          required
          autoFocus
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          className="mt-1 min-h-[48px] w-full rounded-[14px] bg-surface2 px-4 text-[16px] text-ink outline-none focus-visible:ring-2 focus-visible:ring-brand"
        />
        {error ? <ErrorNotice className="mt-3" error={{ ...error, context: "auth" }} /> : null}
        <div className="mt-4 flex gap-2">
          <button
            type="button"
            onClick={onCancel}
            className="ios-press flex h-[46px] flex-1 items-center justify-center rounded-[14px] bg-surface2 text-[15px] font-semibold text-ink"
          >
            Cancel
          </button>
          <button
            type="submit"
            disabled={busy || !password}
            className="ios-press flex h-[46px] flex-1 items-center justify-center rounded-[14px] bg-brand text-[15px] font-semibold text-white disabled:opacity-60"
          >
            {busy ? "Checking…" : "Continue"}
          </button>
        </div>
      </form>
    </div>
  );
}
