"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { usePathname } from "next/navigation";
import { BookUser, LayoutGrid, MessageSquare, Phone, SquarePen } from "lucide-react";
import { workspacePath } from "@/lib/business/paths";

const TABS = [
  { segment: "/inbox", label: "Messages", icon: MessageSquare },
  { segment: "/calls", label: "Calls", icon: Phone },
  { segment: "/new", label: "New", icon: SquarePen },
  { segment: "/contacts", label: "Contacts", icon: BookUser },
  { segment: "/settings", label: "More", icon: LayoutGrid },
] as const;

/**
 * Mobile workspace tab bar (below lg). Hidden on conversation threads
 * (the composer owns the bottom edge there) and while the software
 * keyboard is up so it never covers the composer.
 */
export function MobileTabBar({ businessSlug }: { businessSlug: string }) {
  const pathname = usePathname() ?? "";
  const base = `/w/${businessSlug}`;
  const [keyboardOpen, setKeyboardOpen] = useState(false);

  useEffect(() => {
    const viewport = window.visualViewport;
    if (!viewport) return;
    const vv: VisualViewport = viewport;
    function onResize() {
      // Keyboard open: visible height drops well below the layout height.
      setKeyboardOpen(vv.height < window.innerHeight * 0.72);
    }
    onResize();
    vv.addEventListener("resize", onResize);
    return () => vv.removeEventListener("resize", onResize);
  }, []);

  if (pathname.startsWith(`${base}/c/`)) return null;

  return (
    <nav
      aria-label="Workspace"
      className={`glass-nav fixed inset-x-0 bottom-0 z-40 border-t border-separator lg:hidden ${keyboardOpen ? "translate-y-full" : "translate-y-0"} transition-transform duration-200`}
      style={{ paddingBottom: "var(--sab)" }}
    >
      <div className="mx-auto grid max-w-[560px] grid-cols-5 px-2">
        {TABS.map(({ segment, label, icon: Icon }) => {
          const href = workspacePath(businessSlug, segment);
          const active = pathname === href || pathname.startsWith(`${href}/`) || (segment === "/inbox" && pathname.startsWith(`${base}/c/`));
          return (
            <Link
              key={segment}
              href={href}
              aria-label={label}
              aria-current={active ? "page" : undefined}
              className={`ios-press flex min-h-[56px] flex-col items-center justify-center gap-0.5 ${active ? "text-brand" : "text-muted"}`}
            >
              <Icon className="h-[23px] w-[23px]" aria-hidden />
              <span className={`text-[10.5px] leading-tight ${active ? "font-semibold" : "font-medium"}`}>{label}</span>
            </Link>
          );
        })}
      </div>
    </nav>
  );
}
