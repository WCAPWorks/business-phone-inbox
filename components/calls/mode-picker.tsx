"use client";

import { useState } from "react";
import { Check, MonitorSmartphone, Phone } from "lucide-react";
import { BottomSheet } from "@/components/ui/bottom-sheet";
import type { CallModePreference } from "@/lib/voice/call-mode";

export function CallModePicker({
  open,
  onClose,
  onPick,
  businessName,
  callerIdDisplay,
}: {
  open: boolean;
  onClose: () => void;
  onPick: (mode: CallModePreference, remember: boolean) => void;
  businessName: string;
  callerIdDisplay: string | null;
}) {
  const [remember, setRemember] = useState(true);

  return (
    <BottomSheet open={open} onClose={onClose} label="Choose how to call">
      <p className="text-center text-[17px] font-semibold">How do you want to call?</p>
      <p className="mt-1 text-center text-[14px] leading-snug text-muted">
        The customer sees {businessName}
        {callerIdDisplay ? ` · ${callerIdDisplay}` : ""}.
      </p>
      <div className="mt-4 flex flex-col gap-2 pb-2">
        <button
          type="button"
          onClick={() => onPick("cellular", remember)}
          className="ios-press flex items-center gap-3 rounded-2xl bg-brand px-4 py-3.5 text-left text-white"
        >
          <Phone className="h-6 w-6 shrink-0" strokeWidth={2} aria-hidden />
          <span className="min-w-0 flex-1">
            <span className="block text-[17px] font-semibold leading-tight">
              Cellular <span className="font-medium opacity-85">· Recommended</span>
            </span>
            <span className="mt-0.5 block text-[13px] leading-snug opacity-90">
              Twilio calls your cell, then connects the customer. Most reliable.
            </span>
          </span>
        </button>
        <button
          type="button"
          onClick={() => onPick("browser", remember)}
          className="ios-press flex items-center gap-3 rounded-2xl bg-surface2 px-4 py-3.5 text-left"
        >
          <MonitorSmartphone className="h-6 w-6 shrink-0 text-muted" strokeWidth={2} aria-hidden />
          <span className="min-w-0 flex-1">
            <span className="block text-[17px] font-medium leading-tight">Browser</span>
            <span className="mt-0.5 block text-[13px] leading-snug text-muted">
              Call directly through this device. Needs good Wi-Fi or signal.
            </span>
          </span>
        </button>
        <button
          type="button"
          role="checkbox"
          aria-checked={remember}
          onClick={() => setRemember((value) => !value)}
          className="ios-press mt-1 flex items-center justify-center gap-2 py-2 text-[14px] text-muted"
        >
          <span
            aria-hidden
            className={`flex h-5 w-5 items-center justify-center rounded-md ${remember ? "bg-brand text-white" : "bg-surface2 text-transparent"}`}
          >
            <Check className="h-3.5 w-3.5" strokeWidth={3} />
          </span>
          Remember my choice (change it in Settings)
        </button>
      </div>
    </BottomSheet>
  );
}
