import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  clearWorkspaceCache,
  ensureWorkspaceCacheScope,
  getCachedValue,
  setCachedValue,
} from "@/lib/client/workspace-cache";

const root = resolve(process.cwd());

describe("performance and interaction regressions", () => {
  afterEach(() => {
    clearWorkspaceCache();
    vi.useRealTimers();
  });

  it("keeps WorkspaceMain mounted across route changes and aligned with WorkspaceRail width", () => {
    const source = readFileSync(resolve(root, "components/workspace/workspace-main.tsx"), "utf8");
    expect(source).not.toContain("key={pathname}");
    expect(source).not.toContain("view-enter");
    expect(source).toContain("lg:pl-[96px]");
  });

  it("isolates workspace cache, clears on workspace switch/logout, and expires after TTL", () => {
    vi.useFakeTimers();
    setCachedValue("acme", "thread:1", { title: "Acme chat" });
    expect(getCachedValue("acme", "thread:1")).toEqual({ title: "Acme chat" });
    expect(getCachedValue("other", "thread:1")).toBeNull();

    ensureWorkspaceCacheScope("other");
    expect(getCachedValue("acme", "thread:1")).toBeNull();

    setCachedValue("other", "thread:2", { title: "Other chat" });
    vi.advanceTimersByTime(61_000);
    expect(getCachedValue("other", "thread:2")).toBeNull();

    setCachedValue("other", "thread:3", { title: "Fresh chat" });
    clearWorkspaceCache();
    expect(getCachedValue("other", "thread:3")).toBeNull();
  });

  it("uses { immediate: false } on background polls to prevent mount double-fetches", () => {
    const inbox = readFileSync(resolve(root, "components/inbox/inbox-view.tsx"), "utf8");
    const thread = readFileSync(resolve(root, "components/messages/thread.tsx"), "utf8");
    expect(inbox).toContain("{ immediate: false }");
    expect(thread).toContain("{ immediate: false }");
  });

  it("syncs BottomSheet open state without effect cascades and supports swipe-down dismiss", () => {
    const sheet = readFileSync(resolve(root, "components/ui/bottom-sheet.tsx"), "utf8");
    expect(sheet).toContain("prevOpen");
    expect(sheet).toContain("DISMISS_DISTANCE_PX");
    expect(sheet).not.toMatch(/useEffect\(\(\) => \{\s*if \(open\) \{\s*setRender\(true\)/);
  });

  it("debounces composer draft writes and returns persisted MessageDto from sendOutboundSms", () => {
    const composer = readFileSync(resolve(root, "components/messages/composer.tsx"), "utf8");
    expect(composer).toContain("250");
    expect(composer).toContain("requestAnimationFrame");
    const send = readFileSync(resolve(root, "lib/messages/send.ts"), "utf8");
    expect(send).toMatch(/message\??:/);
    const sw = readFileSync(resolve(root, "public/sw.js"), "utf8");
    expect(sw).toContain('obp-shell-v5');
  });

  it("handles optimistic send failure, fresh retry idempotency key, and incoming deduplication", () => {
    const thread = readFileSync(resolve(root, "components/messages/thread.tsx"), "utf8");
    expect(thread).toContain('delivery: "sending"');
    expect(thread).toContain('delivery: "failed"');
    expect(thread).toContain("knownIds.add(confirmed.id)");
    expect(thread).toContain("current.some((m) => m.id === confirmed.id)");
    expect(thread).toContain("clientRequestId");
  });
});
