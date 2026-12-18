"use client";

import { useEffect, useMemo, useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import { Fingerprint, KeyRound, Mail, ShieldCheck } from "lucide-react";
import { APP_NAME } from "@/lib/constants";
import { createBetterAuthClient } from "@/lib/auth/client";

type Step = "signin" | "signup" | "mfa";

const inputClass = "min-h-[50px] w-full rounded-[16px] border border-separator bg-surface px-4 text-[16px] text-ink outline-none focus-visible:ring-2 focus-visible:ring-brand";

function errorText(error: { message?: string; code?: string } | null | undefined, fallback: string) {
  if (!error) return fallback;
  if (error.code === "INVALID_PASSWORD" || error.code === "INVALID_EMAIL_OR_PASSWORD") return "Email or password is incorrect.";
  if (error.code === "USER_ALREADY_EXISTS" || error.code === "EMAIL_ALREADY_EXISTS") return "An account with this email already exists. Sign in instead.";
  return error.message || fallback;
}

/**
 * Self-managed Better Auth sign-in: email + password, passkeys, account
 * creation, and the two-factor challenge (authenticator code or backup
 * code). Rendered by /login when NEXT_PUBLIC_AUTH_PROVIDER=better-auth.
 */
export function BetterAuthLogin({ redirectTarget }: { redirectTarget: string }) {
  const router = useRouter();
  const [step, setStep] = useState<Step>("signin");
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [code, setCode] = useState("");
  const [useBackupCode, setUseBackupCode] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const client = useMemo(
    () =>
      createBetterAuthClient({
        onTwoFactorRedirect: () => setStep("mfa"),
      }),
    [],
  );

  const [passkeySupported, setPasskeySupported] = useState(false);
  useEffect(() => {
    const timer = window.setTimeout(() => {
      setPasskeySupported("PublicKeyCredential" in window);
    }, 0);
    return () => window.clearTimeout(timer);
  }, []);

  function finish() {
    router.push(redirectTarget);
    router.refresh();
  }

  function needsSecondFactor(result: { data?: unknown; error?: unknown }) {
    const data = result.data as { twoFactorRedirect?: boolean } | null | undefined;
    const code = (result.error as { code?: string } | null | undefined)?.code;
    // A redirect already in progress (step === "mfa") also counts: the
    // twoFactorClient onTwoFactorRedirect hook fires alongside the result.
    return Boolean(data?.twoFactorRedirect) || code === "TWO_FACTOR_REQUIRED" || step === "mfa";
  }

  async function signIn(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const result = await client.signIn.email({ email: email.trim(), password });
      if (result.error) {
        if (needsSecondFactor(result)) {
          setStep("mfa");
          return;
        }
        setError(errorText(result.error, "Sign-in failed."));
        return;
      }
      if (needsSecondFactor(result)) {
        setStep("mfa");
        return;
      }
      finish();
    } catch {
      setError("Sign-in failed. Check your connection and try again.");
    } finally {
      setBusy(false);
    }
  }

  async function signUp(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const result = await client.signUp.email({ email: email.trim(), password, name: name.trim() || email.split("@")[0] || "Operator" });
      if (result.error) {
        setError(errorText(result.error, "Account could not be created."));
        return;
      }
      finish();
    } catch {
      setError("Account could not be created. Try again.");
    } finally {
      setBusy(false);
    }
  }

  async function passkeySignIn() {
    setBusy(true);
    setError(null);
    try {
      const result = await client.signIn.passkey();
      if (result.error) {
        if (needsSecondFactor(result)) {
          setStep("mfa");
          return;
        }
        setError(errorText(result.error, "Passkey sign-in did not work. Use your password, or check that this device has a passkey for this site."));
        return;
      }
      if (needsSecondFactor(result)) {
        setStep("mfa");
        return;
      }
      finish();
    } catch {
      setError("Passkey sign-in was cancelled or failed.");
    } finally {
      setBusy(false);
    }
  }

  async function verifySecondFactor(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const result = useBackupCode
        ? await client.twoFactor.verifyBackupCode({ code: code.trim() })
        : await client.twoFactor.verifyTotp({ code: code.trim() });
      if (result.error) {
        setError(errorText(result.error, useBackupCode ? "That backup code did not work." : "That code did not match. Try again."));
        return;
      }
      finish();
    } catch {
      setError("Verification failed. Try again.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="auth-glow screen-narrow flex min-h-[100dvh] flex-col items-center px-6" style={{ paddingTop: "var(--sat)", paddingBottom: "var(--sab)" }}>
      <div className="flex w-full max-w-[340px] flex-1 flex-col items-center justify-center py-12">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src="/icons/icon-192.png" alt="" width={68} height={68} className="h-[68px] w-[68px] rounded-[16px]" />
        <h1 className="mt-5 text-[26px] font-semibold tracking-tight">{APP_NAME}</h1>
        <p className="mt-1 text-[15px] text-muted">{step === "signup" ? "Create your account" : "Sign in to your business inbox"}</p>
        <p className="px-4 py-2 text-sm text-muted">Managed by your organization · <a className="underline underline-offset-2" href="/legal.html" target="_blank" rel="noopener">Legal &amp; About</a></p>

        {step === "mfa" ? (
          <form onSubmit={verifySecondFactor} className="mt-8 w-full space-y-3">
            <div className="flex items-center gap-2 text-ink">
              <ShieldCheck className="h-5 w-5 text-brand" aria-hidden />
              <h2 className="text-[17px] font-semibold">One more step</h2>
            </div>
            <p className="text-[14px] leading-snug text-muted">
              {useBackupCode
                ? "Enter one of the backup codes you saved when setting up two-factor authentication."
                : "Enter the 6-digit code from your authenticator app."}
            </p>
            <input
              required
              value={code}
              onChange={(e) => setCode(e.target.value)}
              inputMode="text"
              autoComplete="one-time-code"
              aria-label={useBackupCode ? "Backup code" : "Authentication code"}
              placeholder={useBackupCode ? "Backup code" : "123456"}
              className={inputClass}
            />
            {error ? <p role="alert" className="text-[14px] leading-snug text-danger">{error}</p> : null}
            <button type="submit" disabled={busy} className="ios-press flex h-[52px] w-full items-center justify-center rounded-[18px] bg-brand text-[17px] font-semibold text-white disabled:opacity-60">
              {busy ? "Verifying…" : "Verify and sign in"}
            </button>
            <button
              type="button"
              onClick={() => {
                setUseBackupCode((v) => !v);
                setError(null);
              }}
              className="w-full py-1 text-center text-[14px] font-medium text-brand"
            >
              {useBackupCode ? "Use an authenticator code instead" : "Use a backup code instead"}
            </button>
          </form>
        ) : (
          <>
            <form onSubmit={step === "signup" ? signUp : signIn} className="mt-8 w-full space-y-3">
              {step === "signup" ? (
                <input required value={name} onChange={(e) => setName(e.target.value)} placeholder="Your name" aria-label="Name" autoComplete="name" className={inputClass} />
              ) : null}
              <input
                required
                type="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="you@yourbusiness.com"
                aria-label="Email"
                autoComplete="email"
                inputMode="email"
                className={inputClass}
              />
              <input
                required
                type="password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="Password"
                aria-label="Password"
                autoComplete={step === "signup" ? "new-password" : "current-password"}
                className={inputClass}
              />
              {error ? <p role="alert" className="text-[14px] leading-snug text-danger">{error}</p> : null}
              <button type="submit" disabled={busy} className="ios-press flex h-[52px] w-full items-center justify-center gap-2 rounded-[18px] bg-brand text-[17px] font-semibold text-white disabled:opacity-60">
                {step === "signup" ? <KeyRound className="h-5 w-5" aria-hidden /> : <Mail className="h-5 w-5" aria-hidden />}
                {busy ? "Working…" : step === "signup" ? "Create account" : "Sign in"}
              </button>
            </form>

            {passkeySupported ? (
              <button
                type="button"
                onClick={() => void passkeySignIn()}
                disabled={busy}
                className="ios-press mt-3 flex h-[52px] w-full items-center justify-center gap-2 rounded-[18px] border border-separator bg-surface text-[16px] font-semibold text-ink disabled:opacity-60"
              >
                <Fingerprint className="h-5 w-5 text-brand" aria-hidden />
                Sign in with a passkey
              </button>
            ) : null}

            <button
              type="button"
              onClick={() => {
                setStep(step === "signup" ? "signin" : "signup");
                setError(null);
              }}
              className="mt-4 py-1 text-center text-[14px] font-medium text-brand"
            >
              {step === "signup" ? "Already have an account? Sign in" : "New here? Create an account"}
            </button>
            <p className="mt-2 text-center text-[12px] leading-snug text-faint">
              After setup, only invited team members can join a business.
            </p>
          </>
        )}
      </div>
    </main>
  );
}
