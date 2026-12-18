"use client";

import { useEffect } from "react";
import { betterAuthClient } from "@/lib/auth/client";

// Keeps the session cookie sliding so phones that open the app regularly
// never time out. Each touch lets the auth service extend the session and
// re-issue the cookie before it expires.
export function SessionKeepalive() {
  useEffect(() => {
    let lastTouch = 0;
    let inFlight = false;
    const touch = () => {
      if (document.hidden || !navigator.onLine || inFlight || Date.now() - lastTouch < 60_000) return;
      // Signed-out visitors sit on /login: skip the pointless session probe.
      if (window.location.pathname === "/login") return;
      inFlight = true;
      const probe = betterAuthClient ? betterAuthClient.getSession() : Promise.resolve(null);
      probe.then(() => { lastTouch = Date.now(); window.dispatchEvent(new Event("obp:session-renewed")); }).catch(() => {
        /* offline or signed out: ignore */
      }).finally(() => { inFlight = false; });
    };
    touch();
    const onVisible = () => {
      if (document.visibilityState === "visible") touch();
    };
    document.addEventListener("visibilitychange", onVisible);
    const timer = window.setInterval(touch, 6 * 60 * 60 * 1000);
    return () => {
      document.removeEventListener("visibilitychange", onVisible);
      window.clearInterval(timer);
    };
  }, []);
  return null;
}
