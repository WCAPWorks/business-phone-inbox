"use client";

import { useEffect, useMemo, useState } from "react";
import { Fingerprint, ShieldCheck } from "lucide-react";
import { createBetterAuthClient } from "@/lib/auth/client";
import { api, ApiError } from "@/lib/client/api";
import { ErrorNotice } from "@/components/ui/error-notice";

type AuthCapabilities = {
  hasPassword: boolean;
  hasPasskey: boolean;
  twoFactorEnabled: boolean;
};

/**
 * Prompts the signed-in administrator to confirm their identity using
 * whichever methods their account supports (passkey, password, and MFA
 * authenticator/backup code) before modifying sensitive Twilio settings.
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
  const authClient = useMemo(() => createBetterAuthClient(), []);
  const session = authClient.useSession();
  const [caps, setCaps] = useState<AuthCapabilities | null>(null);
  const [password, setPassword] = useState("");
  const [totpCode, setTotpCode] = useState("");
  const [backupCode, setBackupCode] = useState("");
  const [useBackup, setUseBackup] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<{ message: string; code?: string; status?: number } | null>(null);

  useEffect(() => {
    if (!open) return;
    let active = true;
    const timer = window.setTimeout(() => {
      void api<AuthCapabilities>("/api/auth/reauthenticate")
        .then((res) => {
          if (active) setCaps(res);
        })
        .catch(() => {
          if (active) setCaps({ hasPassword: true, hasPasskey: false, twoFactorEnabled: false });
        });
    }, 0);
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [open]);

  if (!open) return null;

  const hasPassword = caps?.hasPassword ?? true;
  const hasPasskey = caps?.hasPasskey ?? false;
  const twoFactorEnabled = caps?.twoFactorEnabled ?? false;
  const showMfaOnly = !hasPassword && twoFactorEnabled;

  async function confirmWithPasskey() {
    setBusy(true);
    setError(null);
    try {
      const currentUserId = session.data?.user?.id;
      const result = await authClient.signIn.passkey();
      if (result?.error) {
        setError({
          message: "Passkey confirmation was cancelled or didn't match this device.",
          code: "PASSKEY_FAILED",
        });
        return;
      }
      const signedInUserId = (result?.data as { user?: { id?: string } } | undefined)?.user?.id;
      if (currentUserId && signedInUserId && signedInUserId !== currentUserId) {
        setError({
          message: "That passkey belongs to a different account. Use the passkey for the currently signed-in admin.",
          code: "ACCOUNT_MISMATCH",
        });
        return;
      }
      await api("/api/auth/reauthenticate", {
        method: "POST",
        body: JSON.stringify({ method: "passkey" }),
      });
      onSuccess();
    } catch (err) {
      setError({
        message: err instanceof ApiError ? err.message : "Could not confirm with your passkey.",
        code: err instanceof ApiError ? err.code : undefined,
        status: err instanceof ApiError ? err.status : undefined,
      });
    } finally {
      setBusy(false);
    }
  }

  async function submitForm(event: React.FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const body = showMfaOnly
        ? {
            method: "totp",
            ...(useBackup ? { backupCode: backupCode.trim() } : { totpCode: totpCode.trim() }),
          }
        : {
            method: "password",
            password,
            ...(twoFactorEnabled
              ? useBackup
                ? { backupCode: backupCode.trim() }
                : { totpCode: totpCode.trim() }
              : {}),
          };
      await api("/api/auth/reauthenticate", {
        method: "POST",
        body: JSON.stringify(body),
      });
      setPassword("");
      setTotpCode("");
      setBackupCode("");
      onSuccess();
    } catch (err) {
      setError({
        message: err instanceof ApiError ? err.message : "Could not confirm your identity.",
        code: err instanceof ApiError ? err.code : undefined,
        status: err instanceof ApiError ? err.status : undefined,
      });
    } finally {
      setBusy(false);
    }
  }

  const canSubmit = showMfaOnly
    ? Boolean(useBackup ? backupCode.trim() : totpCode.trim())
    : Boolean(password) && (!twoFactorEnabled || Boolean(useBackup ? backupCode.trim() : totpCode.trim()));

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Confirm your identity"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4"
    >
      <div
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
          This changes sensitive phone settings. Confirm your identity to unlock changes for 15 minutes.
        </p>

        {hasPasskey ? (
          <button
            type="button"
            disabled={busy}
            onClick={() => void confirmWithPasskey()}
            className="ios-press mt-4 flex h-[48px] w-full items-center justify-center gap-2 rounded-[14px] bg-brand text-[15px] font-semibold text-white disabled:opacity-60"
          >
            <Fingerprint className="h-4.5 w-4.5" aria-hidden />
            {busy ? "Checking…" : "Confirm with passkey"}
          </button>
        ) : null}

        {hasPasskey && (hasPassword || showMfaOnly) ? (
          <div className="my-3 flex items-center gap-2 text-[12px] text-faint">
            <span className="h-px flex-1 bg-hairline" />
            or
            <span className="h-px flex-1 bg-hairline" />
          </div>
        ) : null}

        {hasPassword || showMfaOnly ? (
          <form onSubmit={submitForm}>
            {hasPassword ? (
              <>
                <label htmlFor="reauth-password" className="mt-1 block text-[13px] font-medium text-muted">
                  Your password
                </label>
                <input
                  id="reauth-password"
                  type="password"
                  autoComplete="current-password"
                  required
                  autoFocus={!hasPasskey}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  className="mt-1 min-h-[48px] w-full rounded-[14px] bg-surface2 px-4 text-[16px] text-ink outline-none focus-visible:ring-2 focus-visible:ring-brand"
                />
              </>
            ) : null}

            {twoFactorEnabled ? (
              <div className="mt-3">
                <div className="flex items-center justify-between gap-2">
                  <label htmlFor="reauth-mfa" className="text-[13px] font-medium text-muted">
                    {useBackup ? "Backup code" : "6-digit authenticator code"}
                  </label>
                  <button
                    type="button"
                    onClick={() => setUseBackup((v) => !v)}
                    className="text-[12px] font-medium text-brand hover:underline"
                  >
                    {useBackup ? "Use authenticator app" : "Use backup code"}
                  </button>
                </div>
                <input
                  id="reauth-mfa"
                  type="text"
                  inputMode={useBackup ? "text" : "numeric"}
                  autoComplete="one-time-code"
                  required
                  value={useBackup ? backupCode : totpCode}
                  onChange={(e) => (useBackup ? setBackupCode(e.target.value) : setTotpCode(e.target.value))}
                  placeholder={useBackup ? "xxxx-xxxx" : "123456"}
                  className="mt-1 min-h-[48px] w-full rounded-[14px] bg-surface2 px-4 text-[16px] text-ink tabular-nums outline-none focus-visible:ring-2 focus-visible:ring-brand"
                />
              </div>
            ) : null}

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
                disabled={busy || !canSubmit}
                className={`ios-press flex h-[46px] flex-1 items-center justify-center rounded-[14px] text-[15px] font-semibold disabled:opacity-60 ${
                  hasPasskey ? "bg-surface2 text-ink" : "bg-brand text-white"
                }`}
              >
                {busy ? "Checking…" : "Continue"}
              </button>
            </div>
          </form>
        ) : (
          <>
            {error ? <ErrorNotice className="mt-3" error={{ ...error, context: "auth" }} /> : null}
            <button
              type="button"
              onClick={onCancel}
              className="ios-press mt-3 flex h-[46px] w-full items-center justify-center rounded-[14px] bg-surface2 text-[15px] font-semibold text-ink"
            >
              Cancel
            </button>
          </>
        )}
      </div>
    </div>
  );
}
