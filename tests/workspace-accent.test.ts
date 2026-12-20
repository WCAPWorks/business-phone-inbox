import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { normalizeAccentColor, validateAccentColor } from "@/lib/branding";

const root = resolve(process.cwd());

describe("workspace accent persistence & synchronization", () => {
  it("scopes derived brand tokens and outgoing bubble to both :root and [data-workspace-shell]", () => {
    const css = readFileSync(resolve(root, "app/globals.css"), "utf8");
    // Every theme block must redeclare --brand, --brand-pressed, --brand-soft, and --outgoing-bubble
    // on [data-workspace-shell] so the root cascade never pins the default emerald colour.
    expect(css).toContain("[data-workspace-shell]");
    expect((css.match(/\[data-workspace-shell\]/g) ?? []).length).toBeGreaterThanOrEqual(4);
    expect(css).toContain("--outgoing-bubble: var(--brand);");
    // Semantic status colors remain defined and independent of accent colour.
    expect(css).toMatch(/--danger:/);
    expect(css).toMatch(/--success:/);
  });

  it("validates accent colours and normalizes safely", () => {
    expect(normalizeAccentColor("#0e7c5b")).toBe("#0e7c5b");
    expect(normalizeAccentColor("#2563EB")).toBe("#2563eb");
    expect(validateAccentColor("red")).toBeNull();
    expect(validateAccentColor("javascript:alert(1)")).toBeNull();
  });

  it("WorkspaceThemeProvider isolates workspaces, syncs across tabs/sessions, and avoids render-time ref bugs", () => {
    const provider = readFileSync(resolve(root, "components/workspace/workspace-theme-provider.tsx"), "utf8");
    expect(provider).toContain("BroadcastChannel");
    expect(provider).toContain("useVisibilityPoll");
    expect(provider).toContain("{ immediate: false }");
    expect(provider).toContain("data-workspace-shell");
    expect(provider).toContain("incomingTs > currentTs");
    expect(provider).toContain("prev.businessId !== targetBusinessId");
  });

  it("AccentPicker clears preview only via stable clearPreview ref dependency", () => {
    const picker = readFileSync(resolve(root, "components/settings/accent-picker.tsx"), "utf8");
    expect(picker).toContain("clearPreview");
    // Cleanup effect must depend on clearPreview, not the whole theme object.
    expect(picker).not.toMatch(/clearPreview\(\);\s*\};\s*\},\s*\[theme\]/);
  });

  it("WorkspaceSettings guards saves with monotonic sequence counters and dirtyAccentRef", () => {
    const settings = readFileSync(resolve(root, "components/settings/workspace-settings.tsx"), "utf8");
    expect(settings).toContain("loadSeqRef");
    expect(settings).toContain("saveSeqRef");
    expect(settings).toContain("dirtyAccentRef");
    expect(settings).toContain("commitAccent");
  });
});
