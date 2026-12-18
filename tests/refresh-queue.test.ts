import { describe, expect, it } from "vitest";
import { createRefreshQueue } from "@/lib/client/refresh-queue";

describe("refresh serialization", () => {
  it("coalesces a simultaneous push/focus/timer burst", async () => {
    let calls = 0; const queue = createRefreshQueue(async () => { calls++; });
    await Promise.all(Array.from({ length: 10 }, () => queue.run()));
    expect(calls).toBe(1);
  });
  it("retains one trailing refresh for events arriving during a slow request", async () => {
    let release!: () => void; let calls = 0; let concurrent = 0; let max = 0;
    const queue = createRefreshQueue(async () => { calls++; concurrent++; max = Math.max(max, concurrent); if (calls === 1) await new Promise<void>((resolve) => { release = resolve; }); concurrent--; });
    const first = queue.run(); await Promise.resolve();
    const pending = Array.from({ length: 8 }, () => queue.run()); release();
    await Promise.all([first, ...pending]); expect(calls).toBe(2); expect(max).toBe(1);
  });
  it("aborts stale search/workspace work and prevents further requests", async () => {
    let signal!: AbortSignal;
    const queue = createRefreshQueue(async (current) => { signal = current; });
    await queue.run(); queue.dispose(); expect(signal.aborted).toBe(true);
    await queue.run(); expect(queue.signal.aborted).toBe(true);
  });
  it("recovers after a network error", async () => {
    let calls = 0; const queue = createRefreshQueue(async () => { if (++calls === 1) throw new Error("offline"); });
    await expect(queue.run()).rejects.toThrow("offline"); await queue.run(); expect(calls).toBe(2);
  });
});
