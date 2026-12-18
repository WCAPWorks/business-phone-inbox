"use client";

import { useState } from "react";

export default function AuthorizeClient({ state, challenge, email }: { state: string; challenge: string; email: string }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function authorize() {
    setBusy(true);
    setError("");
    try {
      const response = await fetch("/api/mobile/auth/authorize", {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ state, codeChallenge: challenge }),
      });
      if (!response.ok) throw new Error("Could not authorize this iPhone.");
      const { code } = await response.json() as { code: string };
      window.location.assign(`openbusinessphone://auth/callback?code=${encodeURIComponent(code)}&state=${encodeURIComponent(state)}`);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Authorization failed.");
      setBusy(false);
    }
  }
  return <main className="mx-auto flex min-h-screen max-w-md flex-col justify-center gap-5 p-8">
    <h1 className="text-2xl font-semibold">Sign in to Business Phone Inbox</h1>
    <p>Authorize this iPhone for <strong>{email}</strong>.</p>
    <button type="button" disabled={busy} onClick={() => void authorize()} className="rounded-xl bg-black px-5 py-4 text-white disabled:opacity-50">
      {busy ? "Opening the app…" : "Continue to iPhone app"}
    </button>
    {error ? <p role="alert">{error}</p> : null}
  </main>;
}
