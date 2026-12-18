"use client";

import { Suspense, useEffect, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { api, ApiError } from "@/lib/client/api";

function InviteClaim() {
  const router = useRouter();
  const params = useSearchParams();
  const token = params.get("t") ?? "";
  const [state, setState] = useState<"working" | "signin" | "error" | "done">(() => (token ? "working" : "error"));
  const [message, setMessage] = useState<string | null>(() =>
    token ? null : "This invitation link is missing its token. Ask your administrator to send a new link.",
  );

  useEffect(() => {
    if (!token) return;
    let cancelled = false;
    (async () => {
      try {
        await api("/api/invite/claim", { method: "POST", body: JSON.stringify({ token }) });
        if (cancelled) return;
        setState("done");
        router.push("/");
        router.refresh();
      } catch (err) {
        if (cancelled) return;
        if (err instanceof ApiError && err.status === 401) {
          setState("signin");
        } else {
          setState("error");
          setMessage(err instanceof ApiError ? err.message : "This invitation could not be used.");
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [router, token]);

  return (
    <main className="auth-glow screen-narrow flex min-h-[100dvh] flex-col items-center justify-center px-8 text-center">
      <p className="text-[13px] font-semibold tracking-wide text-brand uppercase">Business Phone Inbox</p>
      <h1 className="mt-2 text-[24px] font-bold tracking-tight text-ink">Join your team</h1>
      {state === "working" ? (
        <p role="status" className="mt-3 text-[15px] text-muted">Checking your invitation…</p>
      ) : state === "signin" ? (
        <>
          <p className="mt-3 max-w-sm text-[15px] leading-snug text-muted">
            Create your account (or sign in) with the email this invitation was made for, your invitation is applied automatically when you sign up with that email.
          </p>
          <button
            type="button"
            onClick={() => router.push(`/login?from=${encodeURIComponent(`/invite?t=${token}`)}`)}
            className="ios-press mt-5 flex h-[50px] w-full max-w-xs items-center justify-center rounded-[18px] bg-brand text-[16px] font-semibold text-white"
          >
            Sign in to continue
          </button>
        </>
      ) : state === "error" ? (
        <p role="alert" className="mt-3 max-w-sm text-[15px] leading-snug text-danger">{message}</p>
      ) : (
        <p role="status" className="mt-3 text-[15px] text-muted">You are in. Opening your inbox…</p>
      )}
    </main>
  );
}

export default function InvitePage() {
  return (
    <Suspense fallback={<main className="screen-narrow flex min-h-[100dvh] items-center justify-center px-8 text-center text-[15px] text-muted">Checking your invitation…</main>}>
      <InviteClaim />
    </Suspense>
  );
}
