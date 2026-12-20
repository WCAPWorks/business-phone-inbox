"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import {
  BarChart3,
  Megaphone,
  MessageSquare,
  Phone,
  Settings,
  SquarePen,
  Users,
  Voicemail,
} from "lucide-react";
import { workspacePath } from "@/lib/business/paths";

const NAV = [
  { segment: "/inbox", label: "Messages", icon: MessageSquare },
  { segment: "/new", label: "New message", icon: SquarePen },
  { segment: "/calls", label: "Calls", icon: Phone },
  { segment: "/campaigns", label: "Campaigns", icon: Megaphone },
  { segment: "/contacts", label: "Contacts", icon: Users },
  { segment: "/voicemails", label: "Voicemail", icon: Voicemail },
  { segment: "/usage", label: "Usage", icon: BarChart3 },
  { segment: "/settings", label: "Settings", icon: Settings },
] as const;

/**
 * Desktop icon rail for workspace screens (1024px+). Mobile keeps the
 * phone-first layouts; the rail never renders below lg.
 */
export function WorkspaceRail({ businessSlug, businessName }: { businessSlug: string; businessName: string }) {
  const pathname = usePathname() ?? "";
  const base = `/w/${businessSlug}`;
  return (
    <nav
      aria-label="Workspace"
      className="fixed inset-y-0 left-0 z-40 hidden w-[96px] flex-col items-center gap-1 border-r border-hairline bg-surface/80 py-3 backdrop-blur-xl lg:flex"
    >
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img src="/icons/icon-192.png" alt="" width={38} height={38} className="mb-1 h-[38px] w-[38px] rounded-[10px]" />
      <span className="mb-3 max-w-[76px] truncate text-center text-[10px] leading-tight text-faint" title={businessName}>
        {businessName}
      </span>
      {NAV.map(({ segment, label, icon: Icon }) => {
        const href = workspacePath(businessSlug, segment);
        const active = pathname === href || pathname.startsWith(`${href}/`) || (segment === "/inbox" && pathname.startsWith(`${base}/c/`));
        return (
          <Link
            key={segment}
            href={href}
            aria-label={label}
            aria-current={active ? "page" : undefined}
            title={label}
            className={`ios-press flex h-[52px] w-[76px] flex-col items-center justify-center gap-0.5 rounded-[14px] transition-colors duration-100 ${active ? "bg-brand-soft text-brand" : "text-muted hover:bg-[var(--row-hover)] hover:text-ink"}`}
          >
            <Icon className="h-[21px] w-[21px]" aria-hidden />
            <span className={`whitespace-nowrap text-[10px] leading-tight ${active ? "font-semibold" : "font-medium"}`}>{label}</span>
          </Link>
        );
      })}
    </nav>
  );
}
