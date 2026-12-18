import Link from "next/link";
import { notFound } from "next/navigation";
import { ChevronLeft } from "lucide-react";
import { formatCallDuration } from "@/lib/voice/duration";
import { CallQualityPanel } from "@/components/calls/call-quality-panel";
import { loadWorkspace } from "@/lib/business/load";
import { workspacePath } from "@/lib/business/paths";
import { getEnv } from "@/lib/env";
import { getCallDetailById } from "@/lib/voice/queries";

export const dynamic = "force-dynamic";

function formatWhen(iso: string | null, timeZone: string): string {
  if (!iso) return "Not reported";
  try {
    return new Intl.DateTimeFormat("en-CA", {
      timeZone,
      month: "short",
      day: "numeric",
      hour: "numeric",
      minute: "2-digit",
      second: "2-digit",
    }).format(new Date(iso));
  } catch {
    return iso;
  }
}

export default async function CallDetailPage({ params }: { params: Promise<{ slug: string; id: string }> }) {
  const { slug, id } = await params;
  const { access } = await loadWorkspace(slug);
  const call = await getCallDetailById(access.business.id, id);
  if (!call) notFound();
  const timeZone = getEnv().APP_TIME_ZONE;
  const title = call.displayName || call.phoneDisplay;

  return (
    <div className="screen-narrow flex h-[100dvh] flex-col" style={{ paddingTop: "var(--sat)" }}>
      <header className="glass-nav z-10 flex items-center px-2 py-1.5">
        <Link
          href={workspacePath(access.business.slug, "/calls")}
          aria-label="Back to Calls"
          className="ios-press chrome-press flex h-11 w-11 items-center justify-center rounded-full text-brand"
        >
          <ChevronLeft className="h-7 w-7" strokeWidth={2.25} />
        </Link>
        <h1 className="min-w-0 flex-1 truncate px-2 text-center text-[17px] font-semibold">{title}</h1>
        <span className="w-11" />
      </header>
      <div className="smooth-scroll flex-1 overflow-y-auto px-4 pb-[calc(var(--sab)+24px)] pt-2">
        <div className="flex flex-col gap-3">
          <section className="overflow-hidden rounded-[18px] bg-surface">
            <Row label="Business" value={access.business.name} />
            <Row label="Customer" value={call.displayName ? `${call.displayName} · ${call.phoneDisplay}` : call.phoneDisplay} />
            <Row label="Mode" value={call.mode === "cellular" ? `Cellular (${call.cellularBridgeMode ?? "direct"})` : call.mode === "native" ? "Native iPhone (Twilio VoIP)" : "Browser (WebRTC)"} />
            <Row label="Status" value={call.status} />
            <Row label="Duration" value={call.durationSeconds != null ? formatCallDuration(call.durationSeconds) : "Not reported"} />
            <Row label="Placed by" value={call.initiatedByName ?? "Not reported"} />
            <Row label="Started" value={formatWhen(call.startedAt, timeZone)} />
            <Row label="Answered" value={formatWhen(call.answeredAt, timeZone)} />
            <Row label="Ended" value={formatWhen(call.endedAt, timeZone)} />
            {call.errorCode || call.errorMessage ? (
              <Row label="Error" value={[call.errorCode, call.errorMessage].filter(Boolean).join(" · ")} />
            ) : null}
            <Row label="Native / SDK parent SID" value={call.twilioParentSid ?? "Not reported"} mono />
            <Row label="PSTN child SID" value={call.twilioChildSid ?? "Not reported"} mono last={!call.conferenceSid} />
            {call.conferenceSid && <Row label="Conference SID" value={call.conferenceSid} mono last />}
          </section>
          <CallQualityPanel summary={call.qualitySummary} cellularQuality={call.cellularQuality} mode={call.mode} />
          <Link
            href={workspacePath(access.business.slug, `/c/${call.conversationId}`)}
            className="ios-press flex h-[50px] items-center justify-center rounded-[18px] bg-surface2 text-[16px] font-semibold"
          >
            Open conversation
          </Link>
        </div>
      </div>
    </div>
  );
}

function Row({ label, value, mono, last }: { label: string; value: string; mono?: boolean; last?: boolean }) {
  return (
    <div className={`flex min-h-[52px] items-center justify-between gap-4 px-4 ${last ? "" : "border-b border-hairline"}`}>
      <span className="shrink-0 text-[15px]">{label}</span>
      <span className={`text-[15px] text-muted ${mono ? "break-all text-right font-mono text-[13px] select-text" : "truncate"}`}>{value}</span>
    </div>
  );
}
