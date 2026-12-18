"use client";

import { useEffect, useRef } from "react";

export type PushSignal = {
  type: "obp:push";
  kind: "inbound" | "outbound";
  conversationId: string | null;
  url: string;
};

/* Instant cross-device sync: when a push lands while the app is open, the
   service worker posts it to the page so the visible view refreshes at once
   instead of waiting for the next poll. Polling stays as the fallback. */
export function usePushRefresh(callback: (signal: PushSignal) => void, conversationId?: string | null) {
  const cb = useRef(callback);
  useEffect(() => {
    cb.current = callback;
  }, [callback]);

  const filter = useRef(conversationId);
  useEffect(() => {
    filter.current = conversationId;
  }, [conversationId]);

  useEffect(() => {
    if (!("serviceWorker" in navigator)) return;
    const onMessage = (event: MessageEvent) => {
      const data = event.data as Partial<PushSignal> | null;
      if (!data || data.type !== "obp:push") return;
      const want = filter.current;
      // A thread only cares about its own conversation; the inbox takes all.
      if (want && data.conversationId && data.conversationId !== want) return;
      void cb.current({
        type: "obp:push",
        kind: data.kind === "outbound" ? "outbound" : "inbound",
        conversationId: data.conversationId ?? null,
        url: typeof data.url === "string" ? data.url : "/",
      });
    };
    navigator.serviceWorker.addEventListener("message", onMessage);
    return () => navigator.serviceWorker.removeEventListener("message", onMessage);
  }, []);
}
