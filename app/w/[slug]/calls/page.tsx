import Link from "next/link";
import { ChevronLeft, Phone } from "lucide-react";
import { formatCallDuration } from "@/lib/voice/duration";
import { loadWorkspace } from "@/lib/business/load";
import { workspacePath } from "@/lib/business/paths";
import { getEnv } from "@/lib/env";
import { listRecentCalls } from "@/lib/voice/queries";

export const dynamic = "force-dynamic";

function formatWhen(iso: string, timeZone: string): string {
  try {
    return new Intl.DateTimeFormat("en-CA", {
      timeZone,
      month: "short",
      day: "numeric",
      hour: "numeric",
      minute: "2-digit",
    }).format(new Date(iso));
  } catch {
    return iso;
  }
}

export default async function CallsPage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const { access } = await loadWorkspace(slug);
  const calls = await listRecentCalls(access.business.id, 50);
  const timeZone = getEnv().APP_TIME_ZONE;

  return (
    <div className="screen-narrow flex h-[100dvh] flex-col" style={{ paddingTop: "var(--sat)" }}>
      <header className="glass-nav z-10 flex items-center px-2 py-1.5">
        <Link
          href={workspacePath(access.business.slug, "/settings")}
          aria-label="Back to Settings"
          className="ios-press chrome-press flex h-11 w-11 items-center justify-center rounded-full text-brand"
        >
          <ChevronLeft className="h-7 w-7" strokeWidth={2.25} />
        </Link>
        <h1 className="flex-1 text-center text-[17px] font-semibold">{access.business.name} calls</h1>
        <span className="w-11" />
      </header>
      <nav aria-label="Calls" className="flex justify-center px-4 pb-2 pt-1">
        <span className="inline-flex rounded-full bg-surface2 p-1" role="group" aria-label="Call history views">
          <span aria-current="page" className="flex h-9 items-center rounded-full bg-surface px-4 text-[14px] font-medium text-ink shadow-[0_1px_3px_rgb(0_0_0/0.14)]">Recents</span>
          <Link href={workspacePath(access.business.slug, "/voicemails")} className="ios-press flex h-9 items-center rounded-full px-4 text-[14px] font-medium text-muted">Voicemail</Link>
        </span>
      </nav>
      <div className="smooth-scroll flex-1 overflow-y-auto px-4 pb-[calc(var(--sab)+24px)] pt-2">
        {calls.length === 0 ? (
          <div className="flex flex-col items-center px-8 py-16 text-center">
            <div className="flex h-[72px] w-[72px] items-center justify-center rounded-full bg-brand-soft text-brand" aria-hidden>
              <Phone className="h-8 w-8" />
            </div>
            <p className="mt-5 text-[19px] font-semibold">No calls yet</p>
            <p className="mt-1.5 max-w-[280px] text-[15px] leading-snug text-muted">Outbound operator calls will appear here.</p>
          </div>
        ) : (
          <section className="overflow-hidden rounded-[18px] border border-hairline bg-surface">
            {calls.map((call, index) => (
              <Link
                key={call.id}
                href={workspacePath(access.business.slug, `/calls/${call.id}`)}
                className={`row-press flex min-h-[64px] items-center gap-3 px-4 py-2 ${index === calls.length - 1 ? "" : "border-b border-hairline"}`}
              >
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-[16px] font-medium">{call.displayName || call.phoneDisplay}</span>
                  <span className="block truncate text-[13px] text-muted">
                    {call.mode === "cellular" ? "Cellular" : call.mode === "native" ? "Native" : "Browser"} · {call.status}
                    {call.durationSeconds != null ? ` · ${formatCallDuration(call.durationSeconds)}` : ""}
                    {call.initiatedByName ? ` · ${call.initiatedByName}` : ""}
                  </span>
                </span>
                <span className="shrink-0 text-[13px] tabular-nums text-muted">{formatWhen(call.createdAt, timeZone)}</span>
              </Link>
            ))}
          </section>
        )}
      </div>
    </div>
  );
}
