/**
 * Per-workspace accent colour.
 *
 * The accent is stored on the business row as a validated hex value
 * and applied as the `--brand-accent` CSS variable on the workspace
 * shell (see app/globals.css, which derives --brand/--brand-pressed/
 * --brand-soft from it per appearance). No arbitrary CSS is stored
 * or injected: values are validated here and by a database CHECK.
 */

export const DEFAULT_ACCENT_COLOR = "#0e7c5b";

export const ACCENT_PRESETS = [
  { name: "Green", hex: "#0e7c5b" },
  { name: "Blue", hex: "#2563eb" },
  { name: "Indigo", hex: "#4f46e5" },
  { name: "Purple", hex: "#9333ea" },
  { name: "Rose", hex: "#e11d48" },
  { name: "Orange", hex: "#ea580c" },
  { name: "Graphite", hex: "#475569" },
  { name: "Teal", hex: "#0f766e" },
] as const;

export function normalizeAccentColor(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const hex = value.trim().toLowerCase();
  if (!/^#[0-9a-f]{6}$/.test(hex)) return null;
  return hex;
}

function relativeLuminance(hex: string): number {
  const channel = (start: number) => {
    const c = parseInt(hex.slice(start, start + 2), 16) / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * channel(1) + 0.7152 * channel(3) + 0.0722 * channel(5);
}

/**
 * Accents back filled buttons with white text, so require at least
 * 3:1 contrast against white (large semibold button labels).
 */
export function accentContrastOk(hex: string): boolean {
  const luminance = relativeLuminance(hex);
  const contrastVsWhite = 1.05 / (luminance + 0.05);
  return contrastVsWhite >= 3.0;
}

export function validateAccentColor(value: unknown): string | null {
  const normalized = normalizeAccentColor(value);
  if (!normalized || !accentContrastOk(normalized)) return null;
  return normalized;
}
