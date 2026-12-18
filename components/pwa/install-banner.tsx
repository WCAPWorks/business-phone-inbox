"use client";

import { useEffect, useState } from "react";
import { Download, Share, X } from "lucide-react";

const KEY = "obp-install-dismissed";

type BeforeInstallPromptEvent = Event & {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: "accepted" | "dismissed" }>;
};

function isStandalone() {
  if (typeof window === "undefined") return true;
  const media = window.matchMedia("(display-mode: standalone)").matches;
  const ios = Boolean((window.navigator as Navigator & { standalone?: boolean }).standalone);
  return media || ios;
}

function isIosSafari() {
  if (typeof navigator === "undefined") return false;
  const ua = navigator.userAgent;
  const ios = /iPad|iPhone|iPod/.test(ua);
  const webkit = /WebKit/.test(ua);
  const notOther = !/CriOS|FxiOS|EdgiOS/.test(ua);
  return ios && webkit && notOther;
}

export function InstallBanner() {
  const [mode, setMode] = useState<"ios" | "chromium" | null>(null);
  const [deferred, setDeferred] = useState<BeforeInstallPromptEvent | null>(null);
  const [note, setNote] = useState<string | null>(null);

  useEffect(() => {
    if (isStandalone()) return;
    if (window.localStorage.getItem(KEY) === "1") return;

    function onBeforeInstall(event: Event) {
      event.preventDefault();
      setDeferred(event as BeforeInstallPromptEvent);
      setMode("chromium");
    }
    function onInstalled() {
      setMode(null);
      setDeferred(null);
      window.localStorage.setItem(KEY, "1");
    }
    window.addEventListener("beforeinstallprompt", onBeforeInstall);
    window.addEventListener("appinstalled", onInstalled);

    const timer = window.setTimeout(() => {
      // iOS has no install prompt API: show manual Share instructions.
      // Chromium shows its own only when beforeinstallprompt fires.
      if (isIosSafari() && !window.matchMedia("(display-mode: standalone)").matches) {
        if (window.localStorage.getItem(KEY) !== "1") setMode("ios");
      }
    }, 0);

    return () => {
      window.clearTimeout(timer);
      window.removeEventListener("beforeinstallprompt", onBeforeInstall);
      window.removeEventListener("appinstalled", onInstalled);
    };
  }, []);

  function dismiss() {
    window.localStorage.setItem(KEY, "1");
    setMode(null);
  }

  async function install() {
    if (!deferred) return;
    await deferred.prompt();
    const choice = await deferred.userChoice;
    if (choice.outcome === "accepted") {
      window.localStorage.setItem(KEY, "1");
      setMode(null);
      setDeferred(null);
    } else {
      setNote("No problem, installing later still works. Use your browser's menu (⋮) and choose Install app, or Share → Add to Home Screen on iPhone.");
      setDeferred(null);
      setMode(null);
      window.setTimeout(() => setNote(null), 10000);
    }
  }

  if (note) {
    return (
      <p role="status" className="mx-4 mb-2 rounded-[14px] bg-brand-soft px-4 py-2.5 text-[13px] leading-snug text-ink">
        {note}
      </p>
    );
  }

  if (!mode) return null;

  return (
    <div className="mx-4 mb-2 rounded-[18px] bg-surface px-4 py-3 shadow-[0_1px_3px_rgb(0_0_0/0.08)] ring-1 ring-hairline">
      <div className="flex items-start gap-3">
        <div className="mt-0.5 flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl bg-brand text-white">
          {mode === "ios" ? <Share className="h-5 w-5" aria-hidden /> : <Download className="h-5 w-5" aria-hidden />}
        </div>
        <div className="min-w-0 flex-1">
          <p className="text-[15px] font-semibold">Install Business Phone Inbox</p>
          <p className="mt-0.5 text-[14px] leading-snug text-muted">
            {mode === "ios"
              ? "Tap Share, then Add to Home Screen. Notifications work after it is installed."
              : "Add it to your device for the full-screen app experience and reliable notifications."}
          </p>
          {mode === "chromium" ? (
            <button
              type="button"
              onClick={() => void install()}
              className="ios-press mt-2 h-[40px] rounded-full bg-brand px-4 text-[14px] font-semibold text-white"
            >
              Install
            </button>
          ) : null}
        </div>
        <button
          type="button"
          className="ios-press chrome-press -mr-2 flex h-11 w-11 items-center justify-center rounded-full text-muted"
          aria-label="Dismiss install guidance"
          onClick={dismiss}
        >
          <X className="h-5 w-5" />
        </button>
      </div>
    </div>
  );
}
