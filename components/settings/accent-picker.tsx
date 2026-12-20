"use client";

import { useEffect } from "react";
import { Check } from "lucide-react";
import { ACCENT_PRESETS, DEFAULT_ACCENT_COLOR, validateAccentColor } from "@/lib/branding";
import { useWorkspaceTheme } from "@/components/workspace/workspace-theme-provider";

/**
 * Workspace accent picker: preset swatches plus an optional custom hex.
 *
 * Inside a workspace shell, previews flow through WorkspaceThemeProvider so
 * navigating away or unmounting never strips a saved accent from `:root`.
 * Outside a workspace (e.g. /setup), applies a scoped document preview and
 * restores the previous value on unmount.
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
  const theme = useWorkspaceTheme();
  const setPreviewAccent = theme?.setPreviewAccent ?? null;
  const clearPreview = theme?.clearPreview ?? null;
  const validHex = validateAccentColor(value);
  const valid = validHex !== null;

  useEffect(() => {
    if (!preview || !setPreviewAccent) return;
    if (validHex) setPreviewAccent(validHex);
  }, [preview, setPreviewAccent, validHex]);

  // Clear preview ONLY on picker unmount (navigation away without saving).
  // `clearPreview` is memoized with stable identity so clicks never trigger cleanup.
  useEffect(() => {
    if (!preview || !clearPreview) return;
    return () => {
      clearPreview();
    };
  }, [preview, clearPreview]);

  // Standalone fallback (e.g. /setup where WorkspaceThemeProvider is absent).
  useEffect(() => {
    if (!preview || theme || !validHex) return;
    const root = document.documentElement;
    const previous = root.style.getPropertyValue("--brand-accent");
    root.style.setProperty("--brand-accent", validHex);
    return () => {
      if (previous) root.style.setProperty("--brand-accent", previous);
      else root.style.removeProperty("--brand-accent");
    };
  }, [preview, theme, validHex]);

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
              style={{
                backgroundColor: preset.hex,
                boxShadow: selected ? "0 0 0 2px var(--surface-solid), 0 0 0 4px currentColor" : undefined,
                color: preset.hex,
              }}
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
        Custom colour code (optional)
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
          Pick one of the colours above or enter a slightly darker colour code like #2563eb so white button text stays easy to read.
        </p>
      ) : null}
    </div>
  );
}
