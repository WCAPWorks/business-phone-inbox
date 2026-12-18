"use client";

import { useSyncExternalStore } from "react";
import { createPortal } from "react-dom";

/** Layout root node that modal overlays portal into, above navigation. */
export const PORTAL_HOST_ID = "portal-host";

const emptySubscribe = () => () => {};

export function WorkspacePortal({ children }: { children: React.ReactNode }) {
  const mounted = useSyncExternalStore(emptySubscribe, () => true, () => false);
  if (!mounted) return null;
  const host = document.getElementById(PORTAL_HOST_ID);
  if (!host) return <>{children}</>;
  return createPortal(children, host);
}
