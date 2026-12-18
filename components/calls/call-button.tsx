"use client";

import { Phone } from "lucide-react";

export function CallButton({
  onCall,
  disabled,
  disabledReason,
}: {
  onCall: () => void;
  disabled: boolean;
  disabledReason: string | null;
}) {
  return (
    <button
      type="button"
      onClick={onCall}
      disabled={disabled}
      aria-label="Call this number"
      title={disabled ? (disabledReason ?? "Calling is unavailable") : "Call this number"}
      className="ios-press chrome-press flex h-11 w-11 shrink-0 items-center justify-center rounded-full text-brand disabled:opacity-40"
    >
      <Phone className="h-[22px] w-[22px]" strokeWidth={2} />
    </button>
  );
}
