"use client";

import { useEffect, useRef } from "react";
import { POLL_INTERVAL_MS } from "@/lib/constants";

export function useVisibilityPoll(callback: () => void | Promise<void>, intervalMs = POLL_INTERVAL_MS) {
  const cb = useRef(callback);
  useEffect(() => { cb.current = callback; }, [callback]);
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    let active = true;
    let running = false;
    const stop = () => { clearTimeout(timer); timer = undefined; };
    const eligible = () => active && !document.hidden && navigator.onLine;
    const run = async () => {
      stop();
      if (!eligible() || running) return;
      running = true;
      try { await cb.current(); } catch { /* next poll retries */ }
      finally {
        running = false;
        if (eligible()) timer = setTimeout(() => void run(), intervalMs);
      }
    };
    const resume = () => {
      if (!eligible()) { stop(); return; }
      // The views share a single-flight queue. Preserve a focus/online event
      // arriving during a request as a coalesced trailing invalidation.
      if (running) { void Promise.resolve(cb.current()).catch(() => {}); return; }
      void run();
    };
    resume();
    document.addEventListener("visibilitychange", resume);
    window.addEventListener("focus", resume);
    window.addEventListener("online", resume);
    window.addEventListener("offline", stop);
    return () => {
      active = false; stop();
      document.removeEventListener("visibilitychange", resume);
      window.removeEventListener("focus", resume);
      window.removeEventListener("online", resume);
      window.removeEventListener("offline", stop);
    };
  }, [intervalMs]);
}
