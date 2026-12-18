"use client";
import { useCallback, useEffect, useRef } from "react";
import { createRefreshQueue } from "@/lib/client/refresh-queue";

/** Scope changes abort old work; callers must check signal before committing
 * state. This queue is shared by timer, push, focus, search and manual actions. */
export function useRefresh(callback: (signal: AbortSignal) => Promise<void>, scope: string) {
  const task = useRef(callback);
  const queue = useRef<ReturnType<typeof createRefreshQueue> | null>(null);
  useEffect(() => { task.current = callback; }, [callback]);
  useEffect(() => {
    const current = createRefreshQueue(async (signal) => {
      const request = new AbortController();
      const abort = () => request.abort();
      signal.addEventListener("abort", abort, { once: true });
      // A stalled fetch must not suppress all future polling indefinitely.
      const timeout = window.setTimeout(abort, 20_000);
      try { await task.current(request.signal); }
      finally { window.clearTimeout(timeout); signal.removeEventListener("abort", abort); }
    });
    queue.current = current;
    return () => { current.dispose(); if (queue.current === current) queue.current = null; };
  }, [scope]);
  return useCallback(async () => {
    if (document.hidden || !navigator.onLine) return;
    await queue.current?.run();
  }, []);
}
