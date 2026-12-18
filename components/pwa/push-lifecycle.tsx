"use client";
import { useEffect } from "react";
import { usePathname } from "next/navigation";
import { clearPreviousPushAccount, reconcilePush, resumePush } from "@/lib/client/push";

export function PushLifecycle({ userId, recipient }: { userId: string; recipient: string }) {
  const pathname = usePathname();
  useEffect(() => {
    resumePush();
    void clearPreviousPushAccount(recipient).catch(() => {}).then(() => reconcilePush());
    let last = Date.now();
    const reconcile = () => {
      if (document.hidden || !navigator.onLine || Date.now() - last < 30_000) return;
      last = Date.now();
      void reconcilePush();
    };
    window.addEventListener("focus", reconcile);
    window.addEventListener("online", reconcile);
    window.addEventListener("obp:session-renewed", reconcile);
    document.addEventListener("visibilitychange", reconcile);
    return () => {
      window.removeEventListener("focus", reconcile);
      window.removeEventListener("online", reconcile);
      window.removeEventListener("obp:session-renewed", reconcile);
      document.removeEventListener("visibilitychange", reconcile);
    };
  }, [userId, recipient, pathname]);
  return null;
}
