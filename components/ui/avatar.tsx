"use client";

import { memo } from "react";
import { Phone } from "lucide-react";

/* Restrained deterministic palette: soft gradients, always white glyphs. */
const PALETTE: Array<[string, string]> = [
  ["#14957a", "#0c7c59"], // brand green
  ["#3aa99e", "#1f8a80"], // teal
  ["#8b83e3", "#6a63d6"], // lavender
  ["#e8934a", "#d3701f"], // warm orange
  ["#e0708a", "#c94f6d"], // rose
  ["#5cb87a", "#35995c"], // green
  ["#7b8aa0", "#5a6b82"], // slate
  ["#9a7ee6", "#7a5fd0"], // violet
];

function hashSeed(seed: string): number {
  let hash = 5381;
  for (let i = 0; i < seed.length; i += 1) {
    hash = (hash * 33 + seed.charCodeAt(i)) >>> 0;
  }
  return hash;
}

export function initialsFor(name: string | null | undefined): string {
  const clean = (name ?? "").trim().replace(/\s+/g, " ");
  if (!clean) return "";
  const parts = clean.split(" ");
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return `${parts[0][0]}${parts[parts.length - 1][0]}`.toUpperCase();
}

function AvatarBase({
  seed,
  name,
  size = 46,
  label,
}: {
  seed: string;
  name: string | null | undefined;
  size?: number;
  label: string;
}) {
  const initials = initialsFor(name);
  const [from, to] = PALETTE[hashSeed(seed) % PALETTE.length];
  const fontSize = initials.length > 1 ? Math.round(size * 0.36) : Math.round(size * 0.44);
  const decorative = !label;
  return (
    <span
      role={decorative ? undefined : "img"}
      aria-label={decorative ? undefined : label}
      aria-hidden={decorative || undefined}
      className="flex shrink-0 items-center justify-center rounded-full font-semibold text-white"
      style={{
        width: size,
        height: size,
        fontSize,
        letterSpacing: "0.01em",
        background: initials ? `linear-gradient(135deg, ${from}, ${to})` : "var(--surface-secondary)",
        color: initials ? "#fff" : "var(--text-tertiary)",
        userSelect: "none",
      }}
    >
      {initials || <Phone style={{ width: size * 0.42, height: size * 0.42 }} strokeWidth={2} aria-hidden />}
    </span>
  );
}

export const Avatar = memo(AvatarBase);
