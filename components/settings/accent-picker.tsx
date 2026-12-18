"use client";

import { useEffect, useRef } from "react";
import { Check } from "lucide-react";
import { ACCENT_PRESETS, DEFAULT_ACCENT_COLOR, validateAccentColor } from "@/lib/branding";

/**
 * Workspace accent picker: preset swatches plus an optional custom
 * hex. Applies a live preview through the `--brand-accent` variable
 * on the document root while editing; the saved value is applied by
 * the workspace layout on the next load.
 */
export function AccentPicker({
  value,
  onChange,
  preview = true,
}: {
  value: string;
  onChange: (hex: string) => void;
  preview?: boolean;
}) {
  const initial = useRef(value);
  useEffect(() => {
    if (!preview) return;
    const root = document.documentElement;
    const previous = root.style.getPropertyValue("--brand-accent");
    root.style.setProperty("--brand-accent", value);
    return () => {
      if (previous) root.style.setProperty("--brand-accent", previous);
      else root.style.removeProperty("--brand-accent");
    };
  }, [value, preview, initial]);

  const valid = validateAccentColor(value) !== null;
  return (
    <div>
      <div className="flex flex-wrap items-center gap-2" role="radiogroup" aria-label="Accent colour">
        {ACCENT_PRESETS.map((preset) => {
          const selected = value.toLowerCase() === preset.hex;
          return (
            <button
              key={preset.hex}
              type="button"
              role="radio"
              aria-checked={selected}
              aria-label={`${preset.name} accent`}
              title={preset.name}
              onClick={() => onChange(preset.hex)}
              className="ios-press flex h-11 w-11 items-center justify-center rounded-full outline-none focus-visible:ring-2 focus-visible:ring-brand"
              style={{ backgroundColor: preset.hex, boxShadow: selected ? "0 0 0 2px var(--surface-solid), 0 0 0 4px currentColor" : undefined, color: preset.hex }}
            >
              {selected ? <Check className="h-5 w-5 text-white" strokeWidth={3} aria-hidden /> : null}
            </button>
          );
        })}
        <label className="ios-press relative flex h-11 w-11 items-center justify-center overflow-hidden rounded-full border border-hairline bg-surface2 text-[11px] font-semibold text-muted" title="Custom colour">
          <span aria-hidden>{valid && !ACCENT_PRESETS.some((p) => p.hex === value.toLowerCase()) ? "" : "+"}</span>
          <input
            type="color"
            value={/^#[0-9a-f]{6}$/i.test(value) ? value : DEFAULT_ACCENT_COLOR}
            onChange={(event) => onChange(event.target.value)}
            className="absolute inset-0 h-full w-full cursor-pointer opacity-0"
            aria-label="Custom accent colour"
          />
        </label>
      </div>
      <label className="mt-3 block text-[13px] font-medium text-muted" htmlFor="accent-custom-hex">
        Custom hex (optional)
      </label>
      <input
        id="accent-custom-hex"
        value={value}
        onChange={(event) => onChange(event.target.value)}
        placeholder="#2563eb"
        spellCheck={false}
        aria-invalid={!valid}
        className="mt-1.5 h-12 w-full rounded-2xl bg-surface2 px-4 font-mono text-[16px] text-ink outline-none focus-visible:ring-2 focus-visible:ring-brand"
      />
      {!valid ? (
        <p role="alert" className="mt-1.5 text-[13px] leading-snug text-danger">
          Use a hex colour like #2563eb. Very pale colours are not allowed because white button text must stay readable.
        </p>
      ) : null}
    </div>
  );
}
