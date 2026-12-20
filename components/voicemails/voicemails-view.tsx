"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { ChevronLeft, Play, Voicemail } from "lucide-react";
import { api } from "@/lib/client/api";
import { withBusiness, workspacePath } from "@/lib/business/paths";
import { formatPhoneDisplay } from "@/lib/phone";

type Voicemail = {
  id: string;
  fromE164: string;
  conversationId: string | null;
  durationSeconds: number | null;
  status: string;
  createdAt: string;
};

function timeLabel(iso: string) {
  const date = new Date(iso);
  return Number.isFinite(date.getTime()) ? date.toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }) : "";
}

export function VoicemailsView({ businessSlug, voiceMode }: { businessSlug: string; voiceMode?: string }) {
  const [items, setItems] = useState<Voicemail[]>([]);
  const [unheard, setUnheard] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [playingId, setPlayingId] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const result = await api<{ items: Voicemail[]; unheardCount: number }>(withBusiness(businessSlug, "/api/voicemails"));
      setItems(result.items);
      setUnheard(result.unheardCount);
      setError(null);
    } catch {
      setError("Voicemails could not be loaded.");
    } finally {
      setLoading(false);
    }
  }, [businessSlug]);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      void load();
    }, 0);
    return () => window.clearTimeout(timer);
  }, [load]);

  async function play(item: Voicemail) {
    setPlayingId(item.id);
    try {
      await api(withBusiness(businessSlug, `/api/voicemails/${item.id}/listened`), { method: "POST", body: JSON.stringify({}) });
    } catch {
      // Playback proceeds below regardless; listening state retries later.
    }
    const audio = new Audio(withBusiness(businessSlug, `/api/voicemails/${item.id}/audio`));
    audio.addEventListener("ended", () => {
      setPlayingId(null);
      void load();
    });
    audio.addEventListener("error", () => setPlayingId(null));
    void audio.play().catch(() => setPlayingId(null));
  }

  return (
    <div className="screen-narrow flex h-[100dvh] flex-col" style={{ paddingTop: "var(--sat)" }}>
      <header className="glass-nav z-10 flex items-center px-2 py-1.5">
        <Link href={workspacePath(businessSlug, "/inbox")} aria-label="Back to Messages" className="ios-press chrome-press flex h-11 w-11 items-center justify-center rounded-full text-brand">
          <ChevronLeft className="h-7 w-7" strokeWidth={2.25} />
        </Link>
        <h1 className="flex-1 text-center text-[17px] font-semibold">
          Voicemail{unheard > 0 ? <span className="text-muted"> · {unheard} new</span> : null}
        </h1>
        <span className="w-11" />
      </header>
      <nav aria-label="Calls" className="flex justify-center px-4 pb-2 pt-1">
        <span className="inline-flex rounded-full bg-surface2 p-1" role="group" aria-label="Call history views">
          <Link href={workspacePath(businessSlug, "/calls")} className="ios-press flex h-9 items-center rounded-full px-4 text-[14px] font-medium text-muted">Recents</Link>
          <span aria-current="page" className="flex h-9 items-center rounded-full bg-surface px-4 text-[14px] font-medium text-ink shadow-[0_1px_3px_rgb(0_0_0/0.14)]">Voicemail</span>
        </span>
      </nav>

      <div className="smooth-scroll flex-1 overflow-y-auto px-4 pb-[calc(var(--sab)+24px)] pt-2">
        {error ? (
          <p role="alert" className="mt-4 rounded-[18px] bg-surface p-4 text-[15px] leading-snug text-danger">{error}</p>
        ) : loading ? (
          <p role="status" className="mt-8 text-center text-[15px] text-muted">Loading voicemails…</p>
        ) : items.length === 0 ? (
          voiceMode === "disabled" ? (
            <div className="mt-10 text-center">
              <span className="mx-auto mb-3 flex h-14 w-14 items-center justify-center rounded-full bg-brand-soft text-brand"><Voicemail className="h-6 w-6" aria-hidden /></span>
              <h2 className="text-[18px] font-semibold text-ink">Built-in voicemail is off</h2>
              <p className="mx-auto mt-1 max-w-[300px] text-[14px] leading-snug text-muted">
                Incoming calls for this workspace are handled outside this app (for example by an external receptionist), so no recordings appear here. Built-in voicemail appears here only when incoming calls are answered by this app.
              </p>
              <p className="mx-auto mt-2 max-w-[300px] text-[14px] leading-snug text-muted">
                To use built-in voicemail, an administrator can enable incoming calls in Settings under Business &amp; calls.
              </p>
            </div>
          ) : (
          <div className="mt-10 text-center">
            <span className="mx-auto mb-3 flex h-14 w-14 items-center justify-center rounded-full bg-brand-soft text-brand"><Voicemail className="h-6 w-6" aria-hidden /></span>
            <h2 className="text-[18px] font-semibold text-ink">No voicemails yet</h2>
            <p className="mx-auto mt-1 max-w-[290px] text-[14px] leading-snug text-muted">
              When a caller reaches voicemail, the message appears here. Voicemail works when incoming calls are enabled in Settings.
            </p>
          </div>
          )
        ) : (
          <ul className="mt-2 overflow-hidden rounded-[18px] border border-hairline bg-surface">
            {items.map((item, index) => (
              <li key={item.id} className={`flex items-center gap-3 px-4 py-3 transition-colors duration-100 hover:bg-[var(--row-hover)] ${index > 0 ? "border-t border-hairline" : ""}`}>
                <button
                  type="button"
                  onClick={() => void play(item)}
                  aria-label={playingId === item.id ? "Playing voicemail" : `Play voicemail from ${formatPhoneDisplay(item.fromE164)}`}
                  className="ios-press flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-brand text-white"
                >
                  <Play className="h-5 w-5" aria-hidden />
                </button>
                <div className="min-w-0 flex-1">
                  <p className="truncate text-[16px] font-medium text-ink">
                    {formatPhoneDisplay(item.fromE164)}
                    {item.status === "new" ? <span className="ml-2 rounded-full bg-brand-soft px-2 py-0.5 text-[11px] font-semibold text-brand">New</span> : null}
                  </p>
                  <p className="truncate text-[13px] text-muted">
                    {timeLabel(item.createdAt)}{item.durationSeconds ? ` · ${item.durationSeconds}s` : ""}
                  </p>
                </div>
                {item.conversationId ? (
                  <Link href={workspacePath(businessSlug, `/c/${item.conversationId}`)} className="shrink-0 text-[14px] font-medium text-brand">
                    Open
                  </Link>
                ) : null}
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}
