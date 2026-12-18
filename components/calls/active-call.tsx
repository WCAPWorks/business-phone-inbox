"use client";

import { useState } from "react";
import { Delete, Mic, MicOff, PhoneOff, Volume2 } from "lucide-react";
import { Avatar } from "@/components/ui/avatar";
import { WorkspacePortal } from "@/components/ui/portal";
import type { VoiceCallState } from "@/hooks/use-voice-call";
import { formatCallDuration } from "@/lib/voice/duration";

const KEYPAD_KEYS = ["1", "2", "3", "4", "5", "6", "7", "8", "9", "*", "0", "#"];

export function ActiveCall({
  displayName,
  phoneDisplay,
  phone,
  businessName,
  callerIdDisplay,
  call,
  mode = "browser",
  onToggleMute,
  onToggleSpeaker,
  onSendDigits,
  onEnd,
  onDismiss,
}: {
  displayName: string | null;
  phoneDisplay: string;
  phone: string;
  businessName: string;
  callerIdDisplay: string | null;
  call: VoiceCallState;
  mode?: "browser" | "cellular";
  onToggleMute: () => void;
  onToggleSpeaker: () => void;
  onSendDigits: (digits: string) => void;
  onEnd: () => void;
  onDismiss: () => void;
}) {
  const [keypadOpen, setKeypadOpen] = useState(false);
  const [dialed, setDialed] = useState("");
  const title = displayName || phoneDisplay;
  const live = call.phase === "connecting" || call.phase === "ringing" || call.phase === "open";
  const cellular = mode === "cellular";

  const statusLine =
    call.phase === "requesting"
      ? "Starting…"
      : call.phase === "connecting"
        ? cellular
          ? "Calling your phone…"
          : "Connecting…"
        : call.phase === "ringing"
          ? cellular
            ? "Answer your phone to connect"
            : "Ringing…"
          : call.phase === "open"
            ? formatCallDuration(call.elapsedSeconds)
            : call.phase === "failed"
              ? (call.error ?? "Call failed")
              : (call.endReason ?? (call.elapsedSeconds > 0 ? `Ended · ${formatCallDuration(call.elapsedSeconds)}` : "Ended"));

  const openCaption = cellular ? "Connected · use your phone's controls" : null;

  function pressKey(key: string) {
    setDialed((current) => (current + key).slice(-24));
    onSendDigits(key);
  }

  return (
    <WorkspacePortal>
    <div
      data-obp-call-active="true"
      className="fixed inset-0 z-[60] flex flex-col bg-app"
      role="dialog"
      aria-modal="true"
      aria-label={`Call with ${title}`}
      style={{ paddingTop: "var(--sat)", paddingBottom: "var(--sab)" }}
    >
      <div className="screen-narrow flex flex-1 flex-col items-center px-6 pb-6 pt-10">
        <Avatar seed={phone} name={displayName} size={88} label={`Avatar for ${title}`} />
        <p className="mt-4 max-w-full truncate text-[26px] font-semibold leading-tight">{title}</p>
        <p className="mt-1 text-[16px] text-muted">{displayName ? phoneDisplay : "Customer"}</p>
        <p role="status" className="mt-2 text-[17px] font-medium tabular-nums text-ink">
          {statusLine}
        </p>
        {openCaption && call.phase === "open" ? (
          <p className="mt-1 text-[14px] text-muted">{openCaption}</p>
        ) : null}
        {dialed && live ? (
          <p className="mt-1 max-w-full truncate text-[15px] tabular-nums text-faint" aria-hidden>
            {dialed}
          </p>
        ) : null}

        <div className="flex-1" />

        {keypadOpen && live ? (
          <div className="mb-5 grid w-full max-w-[300px] grid-cols-3 gap-2.5" role="group" aria-label="Keypad">
            {KEYPAD_KEYS.map((key) => (
              <button
                key={key}
                type="button"
                onClick={() => pressKey(key)}
                aria-label={key === "*" ? "Star" : key === "#" ? "Pound" : `Digit ${key}`}
                className="ios-press flex h-[62px] items-center justify-center rounded-full bg-surface2 text-[24px] font-medium"
              >
                {key}
              </button>
            ))}
            <button
              type="button"
              onClick={() => setDialed((current) => current.slice(0, -1))}
              aria-label="Delete last digit"
              className="ios-press col-start-3 flex h-[62px] items-center justify-center rounded-full text-muted"
            >
              <Delete className="h-6 w-6" strokeWidth={2} />
            </button>
          </div>
        ) : null}

        {live ? (
          <>
            {!cellular ? (
            <div
              className={`flex w-full max-w-[320px] items-start ${call.speakerAvailable ? "justify-between" : "justify-evenly"}`}
            >
              <CallAction
                label={call.muted ? "Unmute" : "Mute"}
                active={call.muted}
                onClick={onToggleMute}
                icon={call.muted ? <MicOff className="h-6 w-6" strokeWidth={2} /> : <Mic className="h-6 w-6" strokeWidth={2} />}
              />
              <CallAction
                label="Keypad"
                active={keypadOpen}
                onClick={() => setKeypadOpen((open) => !open)}
                icon={
                  <span className="grid grid-cols-3 gap-[3px]" aria-hidden>
                    {Array.from({ length: 9 }).map((_, i) => (
                      <span key={i} className="h-[5px] w-[5px] rounded-full bg-current" />
                    ))}
                  </span>
                }
              />
              {call.speakerAvailable ? (
                <CallAction
                  label="Speaker"
                  active={call.speakerOn}
                  onClick={onToggleSpeaker}
                  icon={<Volume2 className="h-6 w-6" strokeWidth={2} />}
                />
              ) : null}
            </div>
            ) : (
              <p className="max-w-[280px] text-center text-[14px] leading-snug text-muted">
                Use your phone&apos;s mute, speaker and keypad, ending here hangs up both legs.
              </p>
            )}
            <button
              type="button"
              onClick={onEnd}
              aria-label="End call"
              className="ios-press mt-7 flex h-[68px] w-[68px] items-center justify-center rounded-full bg-danger text-white"
            >
              <PhoneOff className="h-7 w-7" strokeWidth={2} />
            </button>
          </>
        ) : (
          <button
            type="button"
            onClick={onDismiss}
            className="ios-press mt-2 flex h-[50px] w-full max-w-[320px] items-center justify-center rounded-2xl bg-surface2 text-[17px] font-semibold"
          >
            Close
          </button>
        )}

        <p className="mt-6 text-center text-[13px] leading-snug text-faint">
          {cellular ? `Cellular call · customer sees ${businessName}` : `Calling as ${businessName}`}
          {callerIdDisplay ? (
            <>
              <br />
              {callerIdDisplay}
            </>
          ) : null}
        </p>
      </div>
    </div>
    </WorkspacePortal>
  );
}

function CallAction({
  label,
  icon,
  active,
  disabled,
  disabledHint,
  onClick,
}: {
  label: string;
  icon: React.ReactNode;
  active: boolean;
  disabled?: boolean;
  disabledHint?: string;
  onClick: () => void;
}) {
  return (
    <span className="flex w-[76px] flex-col items-center gap-1.5">
      <button
        type="button"
        onClick={onClick}
        disabled={disabled}
        aria-label={label}
        aria-pressed={active}
        title={disabled ? (disabledHint ?? label) : label}
        className={`ios-press flex h-[60px] w-[60px] items-center justify-center rounded-full disabled:opacity-40 ${
          active ? "bg-brand text-white" : "bg-surface2 text-ink"
        }`}
      >
        {icon}
      </button>
      <span className="text-[12px] font-medium text-muted">{label}</span>
    </span>
  );
}
