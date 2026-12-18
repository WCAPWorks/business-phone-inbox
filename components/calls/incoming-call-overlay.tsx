"use client";

import { Phone, PhoneOff } from "lucide-react";
import { useInboundCall } from "@/hooks/use-inbound-call";
import { formatPhoneDisplay } from "@/lib/phone";

export function IncomingCallOverlay({ businessSlug }: { businessSlug: string }) {
  const { incoming, accept, reject } = useInboundCall(businessSlug);
  if (!incoming) return null;
  const label = incoming.from ? formatPhoneDisplay(incoming.from) : "Unknown caller";
  return (
    <div
      data-obp-call-active="true"
      role="alertdialog"
      aria-label={`Incoming call from ${label}`}
      className="fixed inset-x-0 top-0 z-50 flex justify-center px-4 pt-[calc(env(safe-area-inset-top,0px)+12px)]"
    >
      <div className="flex w-full max-w-md items-center gap-3 rounded-3xl border border-hairline bg-surface p-4 shadow-xl">
        <span className="relative flex h-12 w-12 shrink-0 items-center justify-center rounded-full bg-brand-soft text-[17px] font-bold text-brand" aria-hidden>
          <span className="absolute inset-0 animate-ping rounded-full bg-brand/25" />
          <span className="relative">{label.replace(/[^A-Za-z]/g, "").slice(0, 1).toUpperCase() || "?"}</span>
        </span>
        <div className="min-w-0 flex-1">
          <p className="text-[11px] font-semibold tracking-wide text-muted uppercase">Incoming call</p>
          <p className="truncate text-[17px] font-semibold text-ink">{label}</p>
        </div>
        <button
          type="button"
          onClick={reject}
          aria-label="Decline call"
          className="flex h-12 w-12 items-center justify-center rounded-full bg-danger text-white transition-transform active:scale-95"
        >
          <PhoneOff className="h-5 w-5" aria-hidden />
        </button>
        <button
          type="button"
          onClick={accept}
          aria-label="Answer call"
          className="flex h-12 w-12 animate-pulse items-center justify-center rounded-full bg-brand text-white transition-transform active:scale-95"
        >
          <Phone className="h-5 w-5" aria-hidden />
        </button>
      </div>
    </div>
  );
}
