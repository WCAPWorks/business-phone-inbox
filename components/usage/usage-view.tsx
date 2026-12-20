"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { ChevronLeft, Download } from "lucide-react";
import { api } from "@/lib/client/api";
import { withBusiness, workspacePath } from "@/lib/business/paths";

type Usage = {
  periodDays: number;
  messages: { inbound: number; outbound: number; segments: number; media: number };
  calls: { outbound: number; inbound: number; durationSeconds: number };
  voicemails: number;
  campaigns: number;
  note: string;
};

function minutes(seconds: number) {
  return `${Math.round(seconds / 60)} min`;
}

export function UsageView({ businessSlug }: { businessSlug: string }) {
  const [usage, setUsage] = useState<Usage | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const result = await api<Usage>(withBusiness(businessSlug, "/api/usage?days=30"));
        if (!cancelled) setUsage(result);
      } catch {
        if (!cancelled) setError("Usage could not be loaded. Owners and administrators can view it.");
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [businessSlug]);

  const exportHref = (type: string) => withBusiness(businessSlug, `/api/export?type=${type}`);

  return (
    <div className="screen-narrow flex h-[100dvh] flex-col" style={{ paddingTop: "var(--sat)" }}>
      <header className="glass-nav z-10 flex items-center px-2 py-1.5">
        <Link href={workspacePath(businessSlug, "/inbox")} aria-label="Back to Messages" className="ios-press chrome-press flex h-11 w-11 items-center justify-center rounded-full text-brand">
          <ChevronLeft className="h-7 w-7" strokeWidth={2.25} />
        </Link>
        <h1 className="flex-1 text-center text-[17px] font-semibold">Usage</h1>
        <span className="w-11" />
      </header>

      <div className="smooth-scroll flex-1 overflow-y-auto px-4 pb-[calc(var(--sab)+24px)] pt-2">
        {error ? (
          <p role="alert" className="mt-4 rounded-[18px] bg-surface p-4 text-[15px] leading-snug text-danger">{error}</p>
        ) : !usage ? (
          <p role="status" className="mt-8 text-center text-[15px] text-muted">Loading usage…</p>
        ) : (
          <>
            <h2 className="px-1 pb-1.5 pt-3 text-[13px] font-medium tracking-[0.04em] text-muted uppercase">Last {usage.periodDays} days</h2>
            <section className="overflow-hidden rounded-[18px] border border-hairline bg-surface">
              <Row label="Texts received" value={String(usage.messages.inbound)} />
              <Row label="Texts sent" value={String(usage.messages.outbound)} />
              <Row label="Message segments" value={String(usage.messages.segments)} />
              <Row label="Photos sent with texts" value={String(usage.messages.media)} />
              <Row label="Calls received" value={String(usage.calls.inbound)} />
              <Row label="Calls placed" value={String(usage.calls.outbound)} />
              <Row label="Call time" value={minutes(usage.calls.durationSeconds)} />
              <Row label="Voicemails" value={String(usage.voicemails)} />
              <Row label="Campaigns started" value={String(usage.campaigns)} last />
            </section>
            <p className="mt-3 px-1 text-[13px] leading-snug text-muted">{usage.note}</p>

            <h2 className="px-1 pb-1.5 pt-6 text-[13px] font-medium tracking-[0.04em] text-muted uppercase">Export your data</h2>
            <section className="overflow-hidden rounded-[18px] border border-hairline bg-surface">
              {(["contacts", "messages", "calls"] as const).map((type, index) => (
                <a
                  key={type}
                  href={exportHref(type)}
                  download
                  className={`row-press flex min-h-[52px] items-center justify-between gap-4 px-4 ${index > 0 ? "border-t border-hairline" : ""}`}
                >
                  <span className="text-[16px] capitalize">{type} (CSV)</span>
                  <Download className="h-5 w-5 text-muted" aria-hidden />
                </a>
              ))}
            </section>
            <p className="mt-3 px-1 text-[13px] leading-snug text-muted">
              Exports contain only business records, never passwords or provider keys. Owners and administrators can export.
            </p>
          </>
        )}
      </div>
    </div>
  );
}

function Row({ label, value, last }: { label: string; value: string; last?: boolean }) {
  return (
    <div className={`flex min-h-[52px] items-center justify-between gap-4 px-4 ${last ? "" : "border-b border-hairline"}`}>
      <span className="text-[16px]">{label}</span>
      <span className="text-[16px] text-muted">{value}</span>
    </div>
  );
}
