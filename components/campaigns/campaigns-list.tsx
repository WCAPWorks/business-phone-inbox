"use client";

import Link from "next/link";
import { useState } from "react";
import { ChevronLeft, Plus } from "lucide-react";
import { api } from "@/lib/client/api";
import { withBusiness, workspacePath } from "@/lib/business/paths";
import { BottomSheet } from "@/components/ui/bottom-sheet";
import { summarizeCampaignCounts } from "@/lib/campaigns/counts";
import { ToastPill, useToastMessage } from "@/components/ui/toast";

type CampaignRow = {
  id: string;
  name: string;
  brand: string | null;
  status: string;
  offerExpiresAt: string | null;
  createdAt: string;
  counts: Record<string, number>;
};

const STATUS_TONE: Record<string, string> = {
  draft: "bg-surface2 text-muted",
  review: "bg-brand-soft text-brand",
  approved: "bg-brand-soft text-brand",
  sending: "bg-brand text-white",
  paused: "bg-surface2 text-ink",
  completed: "bg-surface2 text-success",
  cancelled: "bg-surface2 text-faint",
  failed: "bg-danger text-white",
};

export function CampaignsList({
  businessSlug,
  initialItems,
}: {
  businessSlug: string;
  initialItems: CampaignRow[];
}) {
  const [items, setItems] = useState(initialItems);
  const [creating, setCreating] = useState(false);
  const [name, setName] = useState("");
  const [expiry, setExpiry] = useState(() => new Date(Date.now() + 60 * 86_400_000).toISOString().slice(0, 10));
  const [busy, setBusy] = useState(false);
  const { message: toast, show: showToast } = useToastMessage();

  async function refresh() {
    const data = await api<{ items: CampaignRow[] }>(withBusiness(businessSlug, "/api/campaigns"));
    setItems(data.items);
  }

  async function create() {
    if (!name.trim() || busy) return;
    setBusy(true);
    try {
      await api(withBusiness(businessSlug, "/api/campaigns"), {
        method: "POST",
        body: JSON.stringify({ name: name.trim(), offerExpiryDate: expiry }),
      });
      setCreating(false);
      setName("");
      showToast("Campaign created");
      await refresh();
    } catch (error) {
      showToast(error instanceof Error ? error.message : "Could not create campaign.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="screen-wide flex min-h-[100dvh] flex-col" style={{ paddingTop: "var(--sat)" }}>
      <header className="glass-nav z-10 flex items-center gap-1 px-2 py-1.5">
        <Link href={workspacePath(businessSlug, "/inbox")} aria-label="Back to Messages" className="ios-press chrome-press flex h-11 w-11 items-center justify-center rounded-full text-brand">
          <ChevronLeft className="h-7 w-7" strokeWidth={2.25} />
        </Link>
        <h1 className="flex-1 text-center text-[17px] font-semibold">Campaigns</h1>
        <button
          type="button"
          onClick={() => setCreating(true)}
          aria-label="New campaign"
          className="ios-press chrome-press flex h-11 w-11 items-center justify-center rounded-full text-brand"
        >
          <Plus className="h-6 w-6" strokeWidth={2.25} />
        </button>
      </header>

      <div className="smooth-scroll flex-1 overflow-y-auto px-4 pb-[calc(var(--sab)+24px)] pt-2">
        {items.length === 0 ? (
          <div className="px-8 py-16 text-center">
            <p className="text-[19px] font-semibold">No campaigns yet</p>
            <p className="mt-1.5 text-[15px] text-muted">Create one to start an SMS campaign.</p>
          </div>
        ) : (
          <ul className="flex flex-col gap-2">
            {items.map((item) => (
              <li key={item.id}>
                <Link
                  href={workspacePath(businessSlug, `/campaigns/${item.id}`)}
                  className="row-press block rounded-[18px] border border-hairline bg-surface p-4"
                >
                  <div className="flex items-center justify-between gap-3">
                    <p className="min-w-0 truncate text-[17px] font-semibold">{item.name}</p>
                    <span className={`shrink-0 rounded-full px-2.5 py-1 text-[12px] font-semibold uppercase tracking-wide ${STATUS_TONE[item.status] ?? "bg-surface2"}`}>
                      {item.status}
                    </span>
                  </div>
                  <p className="mt-1 text-[13px] text-muted [overflow-wrap:anywhere]">
                    {item.brand} · {new Date(item.createdAt).toLocaleDateString(undefined, { dateStyle: "medium" })}
                    {item.offerExpiresAt ? ` · offer ends ${new Date(item.offerExpiresAt).toLocaleDateString(undefined, { dateStyle: "medium" })}` : ""}
                  </p>
                  {(() => {
                    const summary = summarizeCampaignCounts(item.counts as Parameters<typeof summarizeCampaignCounts>[0]);
                    const started = summary.sent > 0 || summary.failed > 0 || ["sending", "paused", "completed", "failed", "cancelled"].includes(item.status);
                    return (
                      <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-[13px] text-muted">
                        <span>Total <b className="text-ink">{summary.total}</b></span>
                        {started ? (
                          <>
                            <span>Sent <b className="text-ink">{summary.sent}</b></span>
                            <span>Delivered <b className="text-ink">{summary.delivered}</b></span>
                            <span>Failed <b className="text-ink">{summary.failed}</b></span>
                            <span>Pending <b className="text-ink">{summary.pending}</b></span>
                          </>
                        ) : (
                          <>
                            <span>Ready <b className="text-ink">{item.counts.ready}</b></span>
                            <span>Review <b className="text-ink">{item.counts.review}</b></span>
                          </>
                        )}
                      </div>
                    );
                  })()}
                </Link>
              </li>
            ))}
          </ul>
        )}
      </div>

      <BottomSheet open={creating} onClose={() => setCreating(false)} label="New campaign">
        <p className="text-center text-[17px] font-semibold">New campaign</p>
        <label className="mt-4 block text-[14px] font-medium">
          Name
          <input
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="e.g. Spring win-back"
            className="mt-1.5 h-12 w-full min-w-0 rounded-2xl bg-surface2 px-4 text-[16px]"
          />
        </label>
        <label className="mt-3 block min-w-0 text-[14px] font-medium">
          Offer expiry (America/Halifax)
          <input
            type="date"
            value={expiry}
            onChange={(e) => setExpiry(e.target.value)}
            className="mt-1.5 h-12 w-full min-w-0 rounded-2xl bg-surface2 px-4 text-[16px]"
          />
        </label>
        <p className="mt-2 text-[13px] text-muted">No new sends are possible after the expiry day ends.</p>
        <div className="mt-4 flex gap-2 pb-2">
          <button type="button" onClick={() => setCreating(false)} className="ios-press h-[50px] flex-1 rounded-2xl bg-surface2 text-[17px] font-semibold">
            Cancel
          </button>
          <button
            type="button"
            onClick={() => void create()}
            disabled={busy || !name.trim()}
            className="ios-press h-[50px] flex-1 rounded-2xl bg-brand text-[17px] font-semibold text-white disabled:opacity-60"
          >
            {busy ? "Creating…" : "Create draft"}
          </button>
        </div>
      </BottomSheet>
      <ToastPill message={toast} />
    </div>
  );
}
