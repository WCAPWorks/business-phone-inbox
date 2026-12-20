"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { Fingerprint, ShieldCheck, Trash2 } from "lucide-react";
import { createBetterAuthClient } from "@/lib/auth/client";

type PasskeyInfo = { id: string; name?: string | null; createdAt?: string | Date | null };

const inputClass = "min-h-[48px] w-full rounded-[14px] bg-surface2 px-[14px] text-[16px] text-ink outline-none focus-visible:ring-2 focus-visible:ring-brand";

/**
 * Passkey and two-factor enrollment for self-managed Better Auth
 * deployments. Rendered in Settings only when the server resolved the
 * better-auth provider.
 */
export function SecuritySettings() {
  const client = useMemo(() => createBetterAuthClient(), []);
  const session = client.useSession();
  const twoFactorEnabled = Boolean((session.data?.user as { twoFactorEnabled?: boolean } | undefined)?.twoFactorEnabled);

  const [passkeys, setPasskeys] = useState<PasskeyInfo[]>([]);
  const [password, setPassword] = useState("");
  const [code, setCode] = useState("");
  const [totpURI, setTotpURI] = useState<string | null>(null);
  const [backupCodes, setBackupCodes] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const loadPasskeys = useCallback(async () => {
    try {
      const result = await client.passkey.listUserPasskeys();
      if (result.data) setPasskeys(result.data as PasskeyInfo[]);
    } catch {
      // Session may be absent in non-BA previews; the section only renders for BA.
    }
  }, [client]);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      void loadPasskeys();
    }, 0);
    return () => window.clearTimeout(timer);
  }, [loadPasskeys]);

  async function addPasskey() {
    setBusy(true);
    setError(null);
    setMessage(null);
    try {
      const result = await client.passkey.addPasskey({ name: "This device" });
      if (result.error) {
        setError(result.error.message || "Passkey could not be added on this device.");
        return;
      }
      setMessage("Passkey added. You can sign in with it from now on.");
      await loadPasskeys();
    } catch {
      setError("Passkey registration was cancelled or is not supported here.");
    } finally {
      setBusy(false);
    }
  }

  async function deletePasskey(id: string) {
    setBusy(true);
    setError(null);
    try {
      await client.passkey.deletePasskey({ id });
      await loadPasskeys();
    } catch {
      setError("That passkey could not be removed.");
    } finally {
      setBusy(false);
    }
  }

  async function enableTwoFactor(event: React.FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    setMessage(null);
    try {
      const result = await client.twoFactor.enable({ password });
      if (result.error) {
        setError(result.error.message || "Two-factor authentication could not be enabled.");
        return;
      }
      const data = result.data as { totpURI?: string; backupCodes?: string[] } | null;
      setTotpURI(data?.totpURI ?? null);
      setBackupCodes(data?.backupCodes ?? []);
      if (!data?.totpURI) {
        const uri = await client.twoFactor.getTotpUri({ password }).catch(() => null);
        const uriData = uri?.data as { totpURI?: string } | null | undefined;
        if (uriData?.totpURI) setTotpURI(uriData.totpURI);
      }
      setPassword("");
    } catch {
      setError("Two-factor authentication could not be enabled.");
    } finally {
      setBusy(false);
    }
  }

  async function verifyEnrollment(event: React.FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const result = await client.twoFactor.verifyTotp({ code: code.trim() });
      if (result.error) {
        setError(result.error.message || "That code did not match.");
        return;
      }
      setTotpURI(null);
      setCode("");
      setMessage("Two-factor authentication is on.");
      void session.refetch();
    } catch {
      setError("Verification failed.");
    } finally {
      setBusy(false);
    }
  }

  async function disableTwoFactor(event: React.FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    setMessage(null);
    try {
      const result = await client.twoFactor.disable({ password });
      if (result.error) {
        setError(result.error.message || "Two-factor authentication could not be turned off.");
        return;
      }
      setPassword("");
      setMessage("Two-factor authentication is off.");
      void session.refetch();
    } catch {
      setError("Could not turn off two-factor authentication.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <h2 className="px-4 pb-1.5 pt-5 text-[13px] font-medium tracking-[0.04em] text-muted uppercase">Security</h2>

      <section className="overflow-hidden rounded-[18px] border border-hairline bg-surface">
        <div className="px-4 py-3">
          <p className="flex items-center gap-2 text-[16px] font-medium text-ink"><Fingerprint className="h-5 w-5 text-brand" aria-hidden /> Passkeys</p>
          <p className="mt-0.5 text-[13px] leading-snug text-muted">Sign in with your face, fingerprint, or device PIN instead of a password.</p>
        </div>
        {passkeys.length > 0 ? (
          passkeys.map((passkey, index) => (
            <div key={passkey.id} className={`flex items-center justify-between gap-3 border-t border-hairline px-4 py-3 ${index === 0 ? "" : ""}`}>
              <span className="truncate text-[15px] text-ink">{passkey.name || "Passkey"}</span>
              <button
                type="button"
                disabled={busy}
                onClick={() => void deletePasskey(passkey.id)}
                aria-label={`Remove passkey ${passkey.name || ""}`}
                className="ios-press flex h-[36px] w-[36px] shrink-0 items-center justify-center rounded-full bg-surface2 text-danger"
              >
                <Trash2 className="h-4 w-4" aria-hidden />
              </button>
            </div>
          ))
        ) : null}
        <div className="border-t border-hairline px-4 py-3">
          <button type="button" disabled={busy} onClick={() => void addPasskey()} className="ios-press flex h-[46px] w-full items-center justify-center rounded-[12px] bg-brand text-[15px] font-semibold text-white disabled:opacity-60">
            Add a passkey on this device
          </button>
        </div>
      </section>

      <section className="mt-3 rounded-[18px] border border-hairline bg-surface px-4 py-3">
        <p className="flex items-center gap-2 text-[16px] font-medium text-ink"><ShieldCheck className="h-5 w-5 text-brand" aria-hidden /> Two-factor authentication</p>
        <p className="mt-0.5 text-[13px] leading-snug text-muted">
          {twoFactorEnabled
            ? "On. After your password or passkey, you will enter a code from your authenticator app (or a backup code)."
            : "Off. Add an authenticator app for an extra sign-in check."}
        </p>

        {totpURI ? (
          <div className="mt-3 space-y-3">
            <div>
              <p className="text-[13px] font-medium text-muted">1. Add this setup key in your authenticator app</p>
              <input readOnly value={totpURI} aria-label="Authenticator setup key" className={`${inputClass} mt-1 text-[12px]`} onFocus={(e) => e.target.select()} />
            </div>
            {backupCodes.length > 0 ? (
              <div>
                <p className="text-[13px] font-medium text-muted">2. Save these backup codes somewhere safe, shown once</p>
                <p className="mt-1 rounded-[12px] bg-surface2 px-3 py-2 font-mono text-[13px] leading-relaxed text-ink">
                  {backupCodes.join("  ")}
                </p>
              </div>
            ) : null}
            <form onSubmit={verifyEnrollment} className="flex gap-2">
              <input required value={code} onChange={(e) => setCode(e.target.value)} placeholder="3. Enter the 6-digit code" aria-label="Verification code" inputMode="numeric" autoComplete="one-time-code" className={`${inputClass} flex-1`} />
              <button type="submit" disabled={busy} className="ios-press flex h-[48px] shrink-0 items-center justify-center rounded-[14px] bg-brand px-4 text-[15px] font-semibold text-white disabled:opacity-60">
                Turn on
              </button>
            </form>
          </div>
        ) : twoFactorEnabled ? (
          <form onSubmit={disableTwoFactor} className="mt-3 flex gap-2">
            <input required type="password" value={password} onChange={(e) => setPassword(e.target.value)} placeholder="Password to turn off" aria-label="Password to turn off two-factor authentication" autoComplete="current-password" className={`${inputClass} flex-1`} />
            <button type="submit" disabled={busy} className="ios-press flex h-[48px] shrink-0 items-center justify-center rounded-[14px] bg-surface2 px-4 text-[15px] font-semibold text-danger disabled:opacity-60">
              Turn off
            </button>
          </form>
        ) : (
          <form onSubmit={enableTwoFactor} className="mt-3 flex gap-2">
            <input required type="password" value={password} onChange={(e) => setPassword(e.target.value)} placeholder="Confirm your password" aria-label="Password to enable two-factor authentication" autoComplete="current-password" className={`${inputClass} flex-1`} />
            <button type="submit" disabled={busy} className="ios-press flex h-[48px] shrink-0 items-center justify-center rounded-[14px] bg-brand px-4 text-[15px] font-semibold text-white disabled:opacity-60">
              Enable
            </button>
          </form>
        )}

        {error ? <p role="alert" className="mt-3 text-[14px] leading-snug text-danger">{error}</p> : null}
        {message ? <p role="status" className="mt-3 text-[14px] text-success">{message}</p> : null}
      </section>
    </>
  );
}
