"use client";

import { useEffect, useRef, useState } from "react";
import { usePathname } from "next/navigation";
import { RefreshCw, X } from "lucide-react";
import { clearPushDisplay } from "@/lib/client/push";

/**
 * Registers the service worker and offers updates politely:
 * a waiting worker shows a dismissible banner; applying it reloads only
 * when no call is active and the user is not mid-typing in the composer.
 * Checks for updates on focus and every 30 minutes.
 */
export function ServiceWorkerRegister() {
  const pathname = usePathname();
  const [waiting, setWaiting] = useState<ServiceWorker | null>(null);
  const [dismissed, setDismissed] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const acceptedRef = useRef(false);

  useEffect(() => {
    if (["/login", "/denied", "/no-access"].includes(pathname)) void clearPushDisplay().catch(() => {});
  }, [pathname]);

  useEffect(() => {
    if (!("serviceWorker" in navigator)) return;
    let registration: ServiceWorkerRegistration | null = null;
    let cancelled = false;

    async function register() {
      try {
        registration = await navigator.serviceWorker.register("/sw.js", { scope: "/", updateViaCache: "none" });
        if (cancelled) return;
        if (registration.waiting && navigator.serviceWorker.controller) {
          setWaiting(registration.waiting);
        }
        registration.addEventListener("updatefound", () => {
          const worker = registration?.installing;
          if (!worker) return;
          worker.addEventListener("statechange", () => {
            if (worker.state === "installed" && navigator.serviceWorker.controller) {
              setWaiting(worker);
              setDismissed(false);
            }
          });
        });
        const check = () => {
          registration?.update().catch(() => undefined);
        };
        const onVisible = () => {
          if (document.visibilityState === "visible") check();
        };
        document.addEventListener("visibilitychange", onVisible);
        const interval = window.setInterval(check, 30 * 60 * 1000);
        cleanup = () => {
          document.removeEventListener("visibilitychange", onVisible);
          window.clearInterval(interval);
        };
      } catch {
        /* ignore */
      }
    }

    let cleanup = () => undefined;
    function onControllerChange() {
      if (!acceptedRef.current) return;
      if (document.querySelector("[data-obp-call-active]")) {
        setNote("The update is ready. Finish your call, then tap Update to reload.");
        return;
      }
      window.location.reload();
    }
    navigator.serviceWorker.addEventListener("controllerchange", onControllerChange);
    void register();
    return () => {
      cancelled = true;
      cleanup();
      navigator.serviceWorker.removeEventListener("controllerchange", onControllerChange);
    };
  }, []);

  function applyUpdate() {
    if (!waiting) return;
    const blocked = (() => {
      if (document.querySelector("[data-obp-call-active]")) return "Finish your call first, then tap Update.";
      const active = document.activeElement;
      if (active instanceof HTMLTextAreaElement && active.value.trim()) {
        return "You have a message being written. Finish or send it, then tap Update.";
      }
      return null;
    })();
    if (blocked) {
      setNote(blocked);
      return;
    }
    acceptedRef.current = true;
    setNote(null);
    waiting.postMessage({ type: "obp:skipWaiting" });
    // Fallback: if controllerchange never fires, reload shortly after.
    window.setTimeout(() => {
      if (acceptedRef.current && !document.querySelector("[data-obp-call-active]")) window.location.reload();
    }, 3000);
  }

  if (!waiting || dismissed) return null;

  return (
    <div
      role="status"
      className="fixed inset-x-3 bottom-[calc(var(--sab)+76px)] z-[70] mx-auto max-w-md rounded-[18px] bg-surface2 p-3 shadow-[0_12px_40px_rgba(0,0,0,0.22)] lg:bottom-6"
    >
      <div className="flex items-center gap-3">
        <RefreshCw className="h-5 w-5 shrink-0 text-brand" aria-hidden />
        <p className="flex-1 text-[14px] leading-snug text-ink">
          A new version is ready.{note ? ` ${note}` : ""}
        </p>
        <button
          type="button"
          onClick={applyUpdate}
          className="ios-press h-[38px] shrink-0 rounded-full bg-brand px-4 text-[14px] font-semibold text-white"
        >
          Update
        </button>
        <button
          type="button"
          onClick={() => setDismissed(true)}
          aria-label="Dismiss update notice"
          className="ios-press flex h-[38px] w-[38px] shrink-0 items-center justify-center rounded-full text-muted"
        >
          <X className="h-4 w-4" aria-hidden />
        </button>
      </div>
    </div>
  );
}
