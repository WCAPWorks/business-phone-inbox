"use client";

import { Suspense } from "react";
import { useSearchParams } from "next/navigation";
import { BetterAuthLogin } from "@/components/auth/better-auth-login";

function safeRedirectTarget(from: string | null) {
  if (!from || !from.startsWith("/") || from.startsWith("//") || from.includes("\\")) return "/";
  if (/[\u0000-\u0020\u007f]/.test(from)) return "/";
  if (from === "/login" || from.startsWith("/login?")) return "/";
  return from;
}

function LoginForm() {
  const params = useSearchParams();
  return <BetterAuthLogin redirectTarget={safeRedirectTarget(params.get("from"))} />;
}

export default function LoginPage() {
  return (
    <Suspense>
      <LoginForm />
    </Suspense>
  );
}
