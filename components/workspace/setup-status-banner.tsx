import Link from "next/link";
import { ArrowRight, PlugZap } from "lucide-react";
import { workspacePath } from "@/lib/business/paths";

/**
 * Calm, non-blocking banner shown only to owners/admins in the Inbox when
 * Twilio setup is paused, skipped, or not connected yet.
 */
export function SetupStatusBanner({
  businessSlug,
  onboardingStep,
  source,
}: {
  businessSlug: string;
  onboardingStep: string | null;
  source: "env" | "app" | "unconfigured";
}) {
  if (source !== "unconfigured") return null;
  const paused = onboardingStep && onboardingStep !== "completed";
  return (
    <div className="mx-3 mt-2 rounded-[16px] border border-brand/20 bg-brand-soft px-3.5 py-2.5">
      <div className="flex items-center justify-between gap-3">
        <div className="flex min-w-0 items-start gap-2.5">
          <PlugZap className="mt-0.5 h-4 w-4 shrink-0 text-brand" aria-hidden />
          <p className="min-w-0 text-[13px] leading-snug text-ink">
            <span className="font-semibold">Phone service not connected yet.</span>{" "}
            <span className="text-muted">
              {paused ? "Pick up where you left off to connect Twilio." : "Connect Twilio when you're ready to send real texts and calls."}
            </span>
          </p>
        </div>
        <Link
          href={workspacePath(businessSlug, "/onboarding")}
          className="ios-press inline-flex min-h-[36px] shrink-0 items-center gap-1 rounded-full bg-brand px-3.5 text-[13px] font-semibold text-white"
        >
          Finish setup
          <ArrowRight className="h-3.5 w-3.5" aria-hidden />
        </Link>
      </div>
    </div>
  );
}
