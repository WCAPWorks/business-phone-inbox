"use client";

import { useState } from "react";
import { Delete, Phone } from "lucide-react";
import { BottomSheet } from "@/components/ui/bottom-sheet";
import { formatPhoneDisplay, normalizeToE164 } from "@/lib/phone";

const KEYS = ["1", "2", "3", "4", "5", "6", "7", "8", "9", "*", "0", "#"];

export function Dialer({
  open,
  onClose,
  onCall,
  calling,
  error,
}: {
  open: boolean;
  onClose: () => void;
  onCall: (input: { e164: string; displayName: string | null }) => void;
  calling: boolean;
  error: string | null;
}) {
  const [digits, setDigits] = useState("");
  const [name, setName] = useState("");
  const [showName, setShowName] = useState(false);
  const e164 = normalizeToE164(digits);
  const preview = e164 ? formatPhoneDisplay(e164) : null;

  function press(key: string) {
    setDigits((current) => {
      if (current.length >= 24) return current;
      // Keep dialable characters only; formatting is derived on render.
      if (!/^[0-9*#+()\-.\s]+$/.test(key)) return current;
      return `${current}${key}`;
    });
  }

  return (
    <BottomSheet open={open} onClose={onClose} label="Dial a number">
      <p className="text-center text-[17px] font-semibold">Call a number</p>
        <p className="px-4 py-2 text-sm text-muted">No emergency calls. Use another phone. · <a className="underline underline-offset-2" href="/legal.html" target="_blank" rel="noopener">Legal &amp; About</a></p>
      <p className="mt-1 text-center text-[14px] leading-snug text-muted">
        No contact needed, type a number and call. Saving a name is optional.
      </p>

      <div className="mt-4">
        <label className="sr-only" htmlFor="dialer-number">
          Phone number
        </label>
        <input
          id="dialer-number"
          data-autofocus
          type="tel"
          inputMode="tel"
          autoComplete="tel"
          value={digits}
          onChange={(event) => setDigits(event.target.value.slice(0, 24))}
          placeholder="Phone number"
          className="h-[54px] w-full rounded-[18px] bg-surface px-4 text-center text-[20px] tabular-nums tracking-wide text-ink outline-none ring-1 ring-hairline placeholder:text-faint focus:shadow-[0_0_0_2px_var(--brand)]"
        />
        <p className="mt-1.5 h-5 text-center text-[13px] tabular-nums text-muted" aria-live="polite">
          {preview && preview !== digits ? preview : ""}
        </p>
      </div>

      <div className="mx-auto mt-1 grid w-full max-w-[300px] grid-cols-3 gap-2.5" role="group" aria-label="Dial pad">
        {KEYS.map((key) => (
          <button
            key={key}
            type="button"
            onClick={() => press(key)}
            aria-label={key === "*" ? "Star" : key === "#" ? "Pound" : `Digit ${key}`}
            className="ios-press flex h-[62px] items-center justify-center rounded-full bg-surface2 text-[24px] font-medium"
          >
            {key}
          </button>
        ))}
        <button
          type="button"
          onClick={() => setDigits((current) => current.slice(0, -1))}
          aria-label="Delete last digit"
          className="ios-press col-start-3 flex h-[62px] items-center justify-center rounded-full text-muted"
        >
          <Delete className="h-6 w-6" strokeWidth={2} />
        </button>
      </div>

      {showName ? (
        <div className="mt-3">
          <label className="px-1 text-[13px] font-medium text-muted" htmlFor="dialer-name">
            Name <span className="font-normal text-faint">(optional)</span>
          </label>
          <input
            id="dialer-name"
            type="text"
            autoComplete="off"
            value={name}
            onChange={(event) => setName(event.target.value)}
            placeholder="Contact name"
            maxLength={80}
            className="mt-1.5 h-[50px] w-full rounded-2xl bg-surface2 px-4 text-[17px] text-ink outline-none placeholder:text-faint focus:bg-surface focus:shadow-[0_0_0_2px_var(--brand)]"
          />
        </div>
      ) : (
        <button
          type="button"
          onClick={() => setShowName(true)}
          className="ios-press mx-auto mt-3 flex h-10 items-center justify-center rounded-full px-4 text-[14px] font-medium text-brand"
        >
          Add name (optional)
        </button>
      )}

      {error ? (
        <p role="alert" className="mt-2 text-center text-[14px] text-danger">
          {error}
        </p>
      ) : null}

      <button
        type="button"
        onClick={() => {
          if (e164) onCall({ e164, displayName: name.trim() ? name.trim().slice(0, 80) : null });
        }}
        disabled={!e164 || calling}
        className="ios-press mt-3 flex h-[54px] w-full items-center justify-center gap-2 rounded-[18px] bg-brand text-[17px] font-semibold text-white disabled:opacity-40"
      >
        <Phone className="h-[18px] w-[18px]" aria-hidden />
        {calling ? "Opening…" : "Call"}
      </button>
      <div className="pb-2" />
    </BottomSheet>
  );
}
