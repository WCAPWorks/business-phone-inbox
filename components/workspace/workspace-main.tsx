"use client";

import { usePathname } from "next/navigation";

/**
 * Workspace content frame: desktop rail offset plus a subtle view-enter
 * transition keyed by route. Mobile heights shrink by the tab-bar height
 * via the `.workspace-main` rules in globals.css.
 */
export function WorkspaceMain({ children }: { children: React.ReactNode }) {
  const pathname = usePathname() ?? "";
  return (
    <div className="workspace-main lg:pl-[88px]">
      <div key={pathname} className="view-enter">
        {children}
      </div>
    </div>
  );
}
