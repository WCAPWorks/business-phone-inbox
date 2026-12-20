"use client";

import Link from "next/link";
import { Fragment, useCallback, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { ChevronLeft } from "lucide-react";
import { api } from "@/lib/client/api";
import { withBusiness, workspacePath } from "@/lib/business/paths";
import { BottomSheet } from "@/components/ui/bottom-sheet";
import { SelectField } from "@/components/ui/select-field";
import { summarizeCampaignCounts } from "@/lib/campaigns/counts";
import { ToastPill, useToastMessage } from "@/components/ui/toast";

type Gate = { ok: boolean; code: string; detail: string };
type Detail = {
  campaign: Record<string, string | number | boolean | null>;
  counts: Record<string, number>;
  gates: Gate[];
  latestImport: null | {
    filename: string | null;
    rowCount: number;
    acceptedCount: number;
    reviewCount: number;
    excludedCount: number;
    duplicateCount: number;
    suppressedCount: number;
    invalidCount: number;
    issues: Array<{ line: number; phone: string; error: string }> | null;
    createdAt: string;
  };
  pendingSendable: number;
  liveCampaignsEnabled: boolean;
  initialRecipients: { items: Recipient[]; hasMore: boolean };
};
type Recipient = Record<string, string | number | boolean | null> & {
  id: string;
  phoneE164: string;
  previewBody: string;
  previewSegments: number;
  previewEncoding: string;
  previewFrozen: boolean;
};

const STAGES = ["Import", "Validate", "Review", "Approve", "Test", "Send", "Results"];

function stageIndex(detail: Detail) {
  const status = detail.campaign.status as string;
  if (status === "draft") return detail.counts.total > 0 ? 1 : 0;
  if (status === "review") return 2;
  if (status === "approved") return detail.campaign.testSendStatus === "sent" ? 5 : 4;
  if (status === "sending" || status === "paused") return 5;
  return 6;
}

function maskPhone(e164: string) {
  return `••• ••• ${e164.replace(/\D/g, "").slice(-4)}`;
}

function Pill({ tone, children }: { tone: string; children: React.ReactNode }) {
  return (
    <span className={`inline-block rounded-full px-2 py-0.5 text-[12px] font-semibold ${tone}`}>
      {children}
    </span>
  );
}

export function CampaignDetail({
  campaignId,
  businessSlug,
  initial,
}: {
  campaignId: string;
  businessSlug: string;
  initial: Detail;
}) {
  const request = useCallback(
    <T,>(path: string, init?: RequestInit) => api<T>(withBusiness(businessSlug, path), init),
    [businessSlug],
  );
  const [detail, setDetail] = useState(initial);
  const [items, setItems] = useState<Recipient[]>(initial.initialRecipients.items);
  const [page, setPage] = useState(1);
  const [hasMore, setHasMore] = useState(initial.initialRecipients.hasMore);
  const [eligibility, setEligibility] = useState("");
  const [cohort, setCohort] = useState("");
  const [sendStatus, setSendStatus] = useState("");
  const [query, setQuery] = useState("");
  const [revealed, setRevealed] = useState<Set<string>>(new Set());
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState<string | null>(null);
  const [showSend, setShowSend] = useState(false);
  const [confirmation, setConfirmation] = useState("");
  const [testTo, setTestTo] = useState("");
  const [testName, setTestName] = useState("");
  const [testResult, setTestResult] = useState<string | null>(null);
  const [batchNote, setBatchNote] = useState<string | null>(null);
  const router = useRouter();
  const [editOpen, setEditOpen] = useState(false);
  const [editName, setEditName] = useState("");
  const [editBrand, setEditBrand] = useState("");
  const [editBookingUrl, setEditBookingUrl] = useState("");
  const [editExpiry, setEditExpiry] = useState("");
  const [confirmDelete, setConfirmDelete] = useState(false);
  const { message: toast, show: showToast } = useToastMessage();
  const batchLoop = useRef(false);

  async function saveDraftDetails(event: React.FormEvent) {
    event.preventDefault();
    setBusy("edit");
    try {
      await request(`/api/campaigns/${campaignId}`, {
        method: "PATCH",
        body: JSON.stringify({
          name: editName.trim(),
          brand: editBrand.trim(),
          bookingUrl: editBookingUrl.trim() || null,
          offerExpiryDate: editExpiry || null,
        }),
      });
      setEditOpen(false);
      await refresh();
      showToast("Campaign details saved.");
    } catch (error) {
      showToast(error instanceof Error ? error.message : "Could not save campaign details.");
    } finally {
      setBusy(null);
    }
  }

  async function removeCampaign() {
    setBusy("delete");
    try {
      await request(`/api/campaigns/${campaignId}`, { method: "DELETE" });
      router.push(workspacePath(businessSlug, "/campaigns"));
    } catch (error) {
      showToast(error instanceof Error ? error.message : "Could not delete this campaign.");
      setBusy(null);
    }
  }

  const refresh = useCallback(async () => {
    const data = await request<Detail>(`/api/campaigns/${campaignId}`);
    setDetail(data);
    return data;
  }, [campaignId, request]);

  type Filters = { eligibility: string; cohort: string; sendStatus: string; query: string };
  const fetchRecipients = useCallback(
    async (nextPage: number, filters: Filters) => {
      const params = new URLSearchParams({ page: String(nextPage), pageSize: "100" });
      if (filters.eligibility) params.set("eligibility", filters.eligibility);
      if (filters.cohort) params.set("cohort", filters.cohort);
      if (filters.sendStatus) params.set("sendStatus", filters.sendStatus);
      if (filters.query.trim()) params.set("q", filters.query.trim());
      const data = await request<{ items: Recipient[]; hasMore: boolean }>(
        `/api/campaigns/${campaignId}/recipients?${params}`,
      );
      setItems(data.items);
      setPage(nextPage);
      setHasMore(data.hasMore);
    },
    [campaignId, request],
  );

  function currentFilters(): Filters {
    return { eligibility, cohort, sendStatus, query };
  }

  function loadRecipients(nextPage = 1) {
    return fetchRecipients(nextPage, currentFilters());
  }

  function changeFilter(key: keyof Filters, value: string) {
    if (key === "eligibility") setEligibility(value);
    if (key === "cohort") setCohort(value);
    if (key === "sendStatus") setSendStatus(value);
    void fetchRecipients(1, { ...currentFilters(), [key]: value });
  }

  async function act(action: string, extra: Record<string, unknown> = {}) {
    setBusy(action);
    try {
      await request(`/api/campaigns/${campaignId}/transition`, { method: "POST", body: JSON.stringify({ action, ...extra }) });
      await refresh();
      showToast("Done");
    } catch (error) {
      showToast(error instanceof Error ? error.message : "Action failed.");
    } finally {
      setBusy(null);
    }
  }

  async function upload(file: File | undefined) {
    if (!file) return;
    setBusy("import");
    try {
      const csvText = await file.text();
      const result = await request<{ stats: Record<string, number> }>(`/api/campaigns/${campaignId}/import`, {
        method: "POST",
        body: JSON.stringify({ csvText, filename: file.name }),
      });
      await refresh();
      await loadRecipients(1);
      showToast(`Imported: ${result.stats.acceptedCount} ready, ${result.stats.reviewCount} review.`);
    } catch (error) {
      showToast(error instanceof Error ? error.message : "Import failed.");
    } finally {
      setBusy(null);
    }
  }

  async function testSend() {
    if (!testTo.trim()) return;
    setBusy("test");
    setTestResult(null);
    try {
      const result = await request<{ ok: boolean; error?: string; body?: string }>(
        `/api/campaigns/${campaignId}/test-send`,
        { method: "POST", body: JSON.stringify({ to: testTo.trim(), firstName: testName.trim() || undefined }) },
      );
      await refresh();
      setTestResult(result.ok ? `TEST sent. Body:\n${result.body}` : `TEST failed: ${result.error}`);
    } catch (error) {
      setTestResult(error instanceof Error ? error.message : "Test failed.");
    } finally {
      setBusy(null);
    }
  }

  async function runBatchLoop() {
    if (batchLoop.current) return;
    batchLoop.current = true;
    setBatchNote(null);
    try {
      for (let i = 0; i < 60; i += 1) {
        const result = await request<{ done: boolean; reason: string | null; sent: number; status: string }>(
          `/api/campaigns/${campaignId}/send`,
          { method: "POST", body: JSON.stringify({ action: "batch", batchSize: 10 }) },
        );
        await refresh();
        if (result.done) {
          setBatchNote("Completed. No further sends.");
          break;
        }
        if (result.status !== "sending") {
          setBatchNote(result.reason ?? `Campaign is ${result.status}.`);
          break;
        }
        if (result.reason === "reconciliation_required") {
          setBatchNote("Some recipients need manual reconciliation before completion.");
          break;
        }
        if (i === 59) {
          setBatchNote("Batch window finished; press again to continue.");
        }
      }
    } catch (error) {
      setBatchNote(error instanceof Error ? error.message : "Batch failed.");
    } finally {
      batchLoop.current = false;
    }
  }

  async function startLive() {
    setBusy("start");
    try {
      const result = await request<{ done: boolean; reason: string | null; status: string }>(
        `/api/campaigns/${campaignId}/send`,
        { method: "POST", body: JSON.stringify({ action: "start", confirmation, batchSize: 10 }) },
      );
      setShowSend(false);
      setConfirmation("");
      await refresh();
      if (!result.done && result.status === "sending") void runBatchLoop();
      showToast(result.done ? "Campaign completed" : "Sending started");
    } catch (error) {
      showToast(error instanceof Error ? error.message : "Start failed.");
    } finally {
      setBusy(null);
    }
  }

  async function recipientAction(recipientId: string, action: "reconcile" | "resolve") {
    setBusy(recipientId);
    try {
      const result = await request<{ resolved?: boolean; reason?: string }>(`/api/campaigns/${campaignId}/recipients`, {
        method: "POST",
        body: JSON.stringify({ action, recipientId }),
      });
      await loadRecipients(page);
      await refresh();
      showToast(result.reason ?? "Done");
    } catch (error) {
      showToast(error instanceof Error ? error.message : "Action failed.");
    } finally {
      setBusy(null);
    }
  }

  const campaign = detail.campaign;
  const status = campaign.status as string;
  const counts = detail.counts;
  const stage = stageIndex(detail);

  function toggle(set: Set<string>, apply: (next: Set<string>) => void, id: string) {
    const next = new Set(set);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    apply(next);
  }

  return (
    <div className="screen-wide flex min-h-[100dvh] flex-col" style={{ paddingTop: "var(--sat)" }}>
      <header className="glass-nav z-10 flex items-center gap-1 px-2 py-1.5">
        <Link href={workspacePath(businessSlug, "/campaigns")} aria-label="Back to campaigns" className="ios-press chrome-press flex h-11 w-11 items-center justify-center rounded-full text-brand">
          <ChevronLeft className="h-7 w-7" strokeWidth={2.25} />
        </Link>
        <div className="min-w-0 flex-1 text-center">
          <h1 className="truncate text-[17px] font-semibold">{String(campaign.name)}</h1>
          <p className="truncate text-[12px] text-muted">{status.toUpperCase()} · {String(campaign.brand)}</p>
        </div>
        <span className="w-11" />
      </header>

      <div className="smooth-scroll flex-1 overflow-y-auto px-4 pb-[calc(var(--sab)+24px)] pt-3">
        {!detail.liveCampaignsEnabled && ["approved", "sending", "paused"].includes(status) ? (
          <p className="mb-3 rounded-2xl bg-danger px-4 py-3 text-[14px] font-semibold text-white">
            Live campaign sending is DISABLED (ALLOW_LIVE_SMS_CAMPAIGNS=false). Test sends and reviews still work.
          </p>
        ) : null}

        <ol className="flex flex-wrap gap-1.5" aria-label="Campaign stages">
          {STAGES.map((label, i) => (
            <li
              key={label}
              className={`max-w-full rounded-full px-2.5 py-1 text-[12px] font-semibold ${i === stage ? "bg-brand text-white" : i < stage ? "bg-brand-soft text-brand" : "bg-surface2 text-muted"}`}
            >
              {i + 1}. {label}
            </li>
          ))}
        </ol>

        <div className="mt-3 grid grid-cols-3 gap-2 sm:grid-cols-6">
          {[
            ["Total", counts.total],
            ["Ready", counts.ready],
            ["Review", counts.review],
            ["Excluded", counts.excluded],
            ["Skipped", counts.skippedSuppressed],
            ["Pending", summarizeCampaignCounts(counts as Parameters<typeof summarizeCampaignCounts>[0]).pending],
            ["Sent", summarizeCampaignCounts(counts as Parameters<typeof summarizeCampaignCounts>[0]).sent],
            ["Delivered", counts.delivered],
            ["Failed", summarizeCampaignCounts(counts as Parameters<typeof summarizeCampaignCounts>[0]).failed],
            ["Cancelled", counts.cancelled],
          ].map(([label, value]) => (
            <div key={label as string} className="rounded-2xl bg-surface px-3 py-2 text-center">
              <p className="text-[18px] font-bold">{value as number}</p>
              <p className="text-[11px] uppercase tracking-wide text-muted">{label as string}</p>
            </div>
          ))}
        </div>

        <section className="mt-3 rounded-[18px] bg-surface p-4">
          <h2 className="text-[15px] font-semibold">Live-send gates</h2>
        <p className="px-4 py-2 text-sm text-muted">Identify your business, keep proof of consent and remove anyone who asked you to stop. Message fees apply. · <a className="underline underline-offset-2" href="/legal.html" target="_blank" rel="noopener">Legal &amp; About</a></p>
          <ul className="mt-2 flex flex-col gap-1.5">
            {detail.gates.map((gate) => (
              <li key={gate.code} className="flex items-start gap-2 text-[14px]">
                <span className={`mt-0.5 inline-block h-2.5 w-2.5 shrink-0 rounded-full ${gate.ok ? "bg-success" : "bg-danger"}`} />
                <span>
                  <b>{gate.code}</b>, {gate.detail}
                </span>
              </li>
            ))}
          </ul>
          <p className="mt-2 text-[13px] text-muted">
            Sendable now: <b>{detail.pendingSendable}</b> · Test: {String(campaign.testSendStatus ?? "none")}
            {campaign.testSendAt ? ` (${new Date(String(campaign.testSendAt)).toLocaleString("en-CA")})` : ""} · Compliance:{" "}
            {campaign.complianceConfirmedAt ? `confirmed ${new Date(String(campaign.complianceConfirmedAt)).toLocaleString("en-CA")}` : "not confirmed"}
          </p>
        </section>

        <section className="mt-3 flex flex-wrap gap-2">
          {status === "draft" && (
            <button type="button" onClick={() => void act("submit")} disabled={busy !== null || counts.total === 0} className="ios-press h-11 rounded-2xl bg-brand px-5 text-[16px] font-semibold text-white disabled:opacity-50">
              Submit for review
            </button>
          )}
          {status === "review" && (
            <>
              <button type="button" onClick={() => void act("approve")} disabled={busy !== null} className="ios-press h-11 rounded-2xl bg-brand px-5 text-[16px] font-semibold text-white disabled:opacity-50">
                Approve + freeze messages
              </button>
              <button type="button" onClick={() => void act("back")} disabled={busy !== null} className="ios-press h-11 rounded-2xl bg-surface px-5 text-[16px] font-semibold disabled:opacity-50">
                Back to draft
              </button>
            </>
          )}
          {status === "approved" && (
            <>
              {!campaign.complianceConfirmedAt && (
                <button
                  type="button"
                  onClick={() => void act("comply", { confirmed: true })}
                  disabled={busy !== null}
                  className="ios-press h-11 rounded-2xl bg-brand px-5 text-[16px] font-semibold text-white disabled:opacity-50"
                >
                  Confirm compliance
                </button>
              )}
              <button type="button" onClick={() => setShowSend(true)} disabled={busy !== null} className="ios-press h-11 rounded-2xl bg-danger px-5 text-[16px] font-semibold text-white disabled:opacity-50">
                Live send…
              </button>
              <button type="button" onClick={() => void act("invalidate")} disabled={busy !== null} className="ios-press h-11 rounded-2xl bg-surface px-5 text-[16px] font-semibold disabled:opacity-50">
                Send back to review
              </button>
            </>
          )}
          {status === "sending" && (
            <>
              <button type="button" onClick={() => void runBatchLoop()} className="ios-press h-11 rounded-2xl bg-brand px-5 text-[16px] font-semibold text-white">
                Send next batches
              </button>
              <button type="button" onClick={() => void act("pause")} disabled={busy !== null} className="ios-press h-11 rounded-2xl bg-surface px-5 text-[16px] font-semibold disabled:opacity-50">
                Pause
              </button>
            </>
          )}
          {status === "paused" && (
            <button
              type="button"
              disabled={busy !== null}
              onClick={async () => {
                setBusy("resume");
                try {
                  await request(`/api/campaigns/${campaignId}/send`, { method: "POST", body: JSON.stringify({ action: "resume", batchSize: 10 }) });
                  await refresh();
                  void runBatchLoop();
                } catch (error) {
                  showToast(error instanceof Error ? error.message : "Resume failed.");
                } finally {
                  setBusy(null);
                }
              }}
              className="ios-press h-11 rounded-2xl bg-brand px-5 text-[16px] font-semibold text-white disabled:opacity-50"
            >
              Resume sending
            </button>
          )}
          {["sending", "paused"].includes(status) && (
            <>
              <button type="button" onClick={() => void act("cancel")} disabled={busy !== null} className="ios-press h-11 rounded-2xl bg-surface px-5 text-[16px] font-semibold text-danger disabled:opacity-50">
                Cancel remaining
              </button>
              <button type="button" onClick={() => void act("fail")} disabled={busy !== null} className="ios-press h-11 rounded-2xl bg-surface px-5 text-[16px] font-semibold text-danger disabled:opacity-50">
                Mark failed
              </button>
            </>
          )}
          {["draft", "review", "approved"].includes(status) && (
            <button type="button" onClick={() => void act("cancel")} disabled={busy !== null} className="ios-press h-11 rounded-2xl bg-surface px-5 text-[16px] font-semibold text-danger disabled:opacity-50">
              Cancel campaign
            </button>
          )}
          {(counts.needsReconciliation > 0 || counts.sending > 0) && (
            <button
              type="button"
              disabled={busy !== null}
              onClick={async () => {
                setBusy("sweep");
                try {
                  const result = await request<{ swept: number }>(`/api/campaigns/${campaignId}/recipients`, {
                    method: "POST",
                    body: JSON.stringify({ action: "sweep" }),
                  });
                  await refresh();
                  await loadRecipients(page);
                  showToast(`Swept ${result.swept} stale claims to reconciliation.`);
                } catch (error) {
                  showToast(error instanceof Error ? error.message : "Sweep failed.");
                } finally {
                  setBusy(null);
                }
              }}
              className="ios-press h-11 rounded-2xl bg-surface px-5 text-[16px] font-semibold disabled:opacity-50"
            >
              Sweep stale claims
            </button>
          )}
        </section>
        {batchNote && (
          <p role="status" className="mt-2 rounded-2xl bg-surface2 px-4 py-2.5 text-[14px]">{batchNote}</p>
        )}

        {status === "approved" && !campaign.complianceConfirmedAt && (
          <section className="mt-3 rounded-[18px] bg-surface p-4">
            <h2 className="text-[15px] font-semibold">Compliance confirmation</h2>
            <p className="mt-1 text-[14px] text-muted">
              I have checked that we can contact these recipients, that the message identifies us and gives our contact details, and that people can unsubscribe.
            </p>
          </section>
        )}

        {status === "draft" ? (
          <section className="mt-3 rounded-[18px] bg-surface p-4">
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0">
                <h2 className="text-[15px] font-semibold">Campaign details</h2>
                <p className="mt-1 text-[13px] leading-snug text-muted [overflow-wrap:anywhere]">
                  {String(campaign.name)} · Brand shown in messages: {String(campaign.brand)}
                  {campaign.bookingUrl ? ` · ${String(campaign.bookingUrl)}` : ""}
                </p>
              </div>
              <button type="button" onClick={() => { setEditName(String(campaign.name ?? "")); setEditBrand(String(campaign.brand ?? "")); setEditBookingUrl(String(campaign.bookingUrl ?? "")); setEditExpiry(campaign.offerExpiresAt ? new Date(String(campaign.offerExpiresAt)).toISOString().slice(0, 10) : ""); setEditOpen((v) => !v); }} className="ios-press shrink-0 rounded-full bg-surface2 px-3 py-1.5 text-[13px] font-semibold text-brand">
                {editOpen ? "Close" : "Edit details"}
              </button>
            </div>
            {editOpen ? (
              <form onSubmit={saveDraftDetails} className="mt-3 space-y-2">
                <label className="block text-[13px] font-medium text-muted" htmlFor="camp-name">Campaign name (internal only)</label>
                <input id="camp-name" required value={editName} onChange={(e) => setEditName(e.target.value)} className="min-h-[48px] w-full rounded-[14px] bg-surface2 px-[14px] text-[16px] text-ink outline-none focus-visible:ring-2 focus-visible:ring-brand" />
                <label className="block text-[13px] font-medium text-muted" htmlFor="camp-brand">Brand name shown in messages</label>
                <input id="camp-brand" value={editBrand} onChange={(e) => setEditBrand(e.target.value)} className="min-h-[48px] w-full rounded-[14px] bg-surface2 px-[14px] text-[16px] text-ink outline-none focus-visible:ring-2 focus-visible:ring-brand" />
                <label className="block text-[13px] font-medium text-muted" htmlFor="camp-url">Booking link in messages (optional)</label>
                <input id="camp-url" value={editBookingUrl} onChange={(e) => setEditBookingUrl(e.target.value)} placeholder="https://yourbusiness.com/book" inputMode="url" className="min-h-[48px] w-full rounded-[14px] bg-surface2 px-[14px] text-[16px] text-ink outline-none focus-visible:ring-2 focus-visible:ring-brand" />
                <label className="block text-[13px] font-medium text-muted" htmlFor="camp-expiry">Offer expiry date (optional)</label>
                <input id="camp-expiry" type="date" value={editExpiry} onChange={(e) => setEditExpiry(e.target.value)} className="min-h-[48px] w-full min-w-0 rounded-[14px] bg-surface2 px-[14px] text-[16px] text-ink outline-none focus-visible:ring-2 focus-visible:ring-brand" />
                <p className="text-[12px] leading-snug text-faint">Changes apply to this draft only. Approved and sent campaigns cannot be edited.</p>
                <button type="submit" disabled={busy !== null} className="ios-press flex h-[48px] w-full items-center justify-center rounded-[14px] bg-brand text-[16px] font-semibold text-white disabled:opacity-60">
                  {busy === "edit" ? "Saving…" : "Save details"}
                </button>
              </form>
            ) : null}
          </section>
        ) : null}

        {(status === "draft" || status === "cancelled") ? (
          <section className="mt-3 rounded-[18px] bg-surface p-4">
            <h2 className="text-[15px] font-semibold text-danger">Delete this campaign</h2>
            <p className="mt-1 text-[13px] leading-snug text-muted">Deletes the campaign, its imported recipient list, and its drafts. Sent history in earlier campaigns is not affected. This cannot be undone.</p>
            {confirmDelete ? (
              <div className="mt-2 flex gap-2">
                <button type="button" disabled={busy !== null} onClick={() => void removeCampaign()} className="ios-press flex h-[44px] flex-1 items-center justify-center rounded-[14px] bg-danger text-[15px] font-semibold text-white disabled:opacity-50">
                  {busy === "delete" ? "Deleting…" : "Yes, delete campaign"}
                </button>
                <button type="button" onClick={() => setConfirmDelete(false)} className="ios-press flex h-[44px] flex-1 items-center justify-center rounded-[14px] bg-surface2 text-[15px] font-semibold text-ink">
                  Keep campaign
                </button>
              </div>
            ) : (
              <button type="button" onClick={() => setConfirmDelete(true)} className="ios-press mt-2 flex h-[44px] w-full items-center justify-center rounded-[14px] bg-surface2 text-[15px] font-semibold text-danger sm:w-auto sm:px-5">
                Delete campaign
              </button>
            )}
          </section>
        ) : null}

        {["draft", "review"].includes(status) && (
          <section className="mt-3 rounded-[18px] bg-surface p-4">
            <h2 className="text-[15px] font-semibold">Import recipients (strict CSV v1)</h2>
            <p className="mt-1 text-[13px] text-muted">Importing replaces the draft list and never sends. Re-importing the same file is rejected.</p>
            <input
              type="file"
              accept=".csv,text/csv"
              disabled={busy !== null}
              onChange={(e) => void upload(e.target.files?.[0])}
              className="mt-2 text-[14px]"
            />
            {detail.latestImport && (
              <div className="mt-2 text-[13px] text-muted">
                <p>
                  Last import: {detail.latestImport.filename ?? "file"} · {detail.latestImport.rowCount} rows ·{" "}
                  {detail.latestImport.acceptedCount} ready · {detail.latestImport.reviewCount} review ·{" "}
                  {detail.latestImport.excludedCount} excluded · {detail.latestImport.suppressedCount} suppressed ·{" "}
                  {detail.latestImport.duplicateCount} duplicates · {detail.latestImport.invalidCount} invalid
                </p>
                {detail.latestImport.issues && detail.latestImport.issues.length > 0 && (
                  <ul className="mt-1 flex max-h-32 flex-col gap-0.5 overflow-y-auto">
                    {detail.latestImport.issues.slice(0, 30).map((issue, i) => (
                      <li key={i}>line {issue.line}: {maskPhone(issue.phone)}, {issue.error}</li>
                    ))}
                  </ul>
                )}
              </div>
            )}
          </section>
        )}

        {["approved", "paused", "sending"].includes(status) && (
          <section className="mt-3 rounded-[18px] bg-surface p-4">
            <h2 className="text-[15px] font-semibold">TEST send (single number, never touches recipients)</h2>
            <div className="mt-2 flex flex-col gap-2 sm:flex-row">
              <input value={testTo} onChange={(e) => setTestTo(e.target.value)} placeholder="+19025550100" className="h-11 flex-1 rounded-2xl bg-surface2 px-4 text-[16px]" />
              <input value={testName} onChange={(e) => setTestName(e.target.value)} placeholder="Test first name" className="h-11 flex-1 rounded-2xl bg-surface2 px-4 text-[16px]" />
              <button type="button" onClick={() => void testSend()} disabled={busy !== null || !testTo.trim()} className="ios-press h-11 rounded-2xl bg-brand px-5 text-[16px] font-semibold text-white disabled:opacity-50">
                {busy === "test" ? "Sending…" : "Send TEST"}
              </button>
            </div>
            {testResult && <pre className="mt-2 whitespace-pre-wrap rounded-2xl bg-surface2 p-3 text-[13px]">{testResult}</pre>}
          </section>
        )}

        <section className="mt-3 rounded-[18px] border border-hairline bg-surface p-4">
          <h2 className="text-[15px] font-semibold">Recipients</h2>
          <div className="mt-2 flex flex-wrap gap-2">
            <SelectField
              variant="compact"
              ariaLabel="Eligibility filter"
              value={eligibility}
              onChange={(next) => changeFilter("eligibility", next)}
              options={[
                { value: "", label: "All eligibility" },
                { value: "ready", label: "Ready" },
                { value: "review", label: "Review" },
                { value: "excluded", label: "Excluded" },
              ]}
            />
            <SelectField
              variant="compact"
              ariaLabel="Year filter"
              value={cohort}
              onChange={(next) => changeFilter("cohort", next)}
              options={[
                { value: "", label: "2025 + 2026" },
                { value: "2026", label: "2026" },
                { value: "2025", label: "2025" },
              ]}
            />
            <SelectField
              variant="compact"
              ariaLabel="Delivery filter"
              value={sendStatus}
              onChange={(next) => changeFilter("sendStatus", next)}
              options={[
                { value: "", label: "All delivery" },
                { value: "pending", label: "Pending" },
                { value: "sending", label: "Sending" },
                { value: "sent", label: "Sent" },
                { value: "delivered", label: "Delivered" },
                { value: "undelivered", label: "Undelivered" },
                { value: "failed", label: "Failed" },
                { value: "skipped_suppressed", label: "Skipped" },
                { value: "needs_reconciliation", label: "Needs reconciliation" },
                { value: "cancelled", label: "Cancelled" },
              ]}
            />
            <input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={(e) => e.key === "Enter" && void loadRecipients(1)}
              placeholder="Search name / number / ID"
              className="h-10 min-w-40 flex-1 rounded-xl bg-surface2 px-3 text-[14px]"
            />
            <button type="button" onClick={() => void loadRecipients(1)} className="ios-press h-10 rounded-xl bg-surface2 px-4 text-[14px] font-semibold">
              Search
            </button>
          </div>
          <div className="smooth-scroll mt-2 overflow-x-auto">
            <table className="w-full min-w-[880px] border-collapse text-left text-[13px]">
              <thead>
                <tr className="text-muted">
                  <th className="border-b border-hairline py-2 pr-3 font-medium">Eligibility</th>
                  <th className="border-b border-hairline py-2 pr-3 font-medium">Name</th>
                  <th className="border-b border-hairline py-2 pr-3 font-medium">Phone</th>
                  <th className="border-b border-hairline py-2 pr-3 font-medium">Cohort</th>
                  <th className="border-b border-hairline py-2 pr-3 font-medium">Consent</th>
                  <th className="border-b border-hairline py-2 pr-3 font-medium">Delivery</th>
                  <th className="border-b border-hairline py-2 pr-3 font-medium">Reason</th>
                  <th className="border-b border-hairline py-2 font-medium">Message</th>
                </tr>
              </thead>
              <tbody>
                {items.map((row) => (
                  <Fragment key={row.id}>
                    <tr key={row.id} className="align-top">
                      <td className="border-b border-hairline py-2 pr-3">
                        <Pill tone={row.eligibility === "ready" ? "bg-brand-soft text-brand" : row.eligibility === "review" ? "bg-surface2 text-ink" : "bg-surface2 text-faint"}>
                          {String(row.eligibility)}
                        </Pill>
                      </td>
                      <td className="border-b border-hairline py-2 pr-3">{String(row.originalFirstName ?? "Not reported")}</td>
                      <td className="border-b border-hairline py-2 pr-3">
                        <button
                          type="button"
                          onClick={() => toggle(revealed, setRevealed, row.id)}
                          title="Reveal full number"
                          className="underline decoration-dotted"
                        >
                          {revealed.has(row.id) ? row.phoneE164 : maskPhone(row.phoneE164)}
                        </button>
                      </td>
                      <td className="border-b border-hairline py-2 pr-3">{String(row.cohort)}</td>
                      <td className="border-b border-hairline py-2 pr-3">{String(row.consentBasis ?? "Not reported").replace("existing_business_relationship", "EBR")}</td>
                      <td className="border-b border-hairline py-2 pr-3">
                        {String(row.sendStatus)}
                        {row.sendStatus === "needs_reconciliation" && (
                          <span className="ml-1 inline-flex gap-1">
                            <button type="button" disabled={busy !== null} onClick={() => void recipientAction(row.id, "reconcile")} className="underline">reconcile</button>
                            <button type="button" disabled={busy !== null} onClick={() => void recipientAction(row.id, "resolve")} className="underline">resolve</button>
                          </span>
                        )}
                        {row.twilioErrorCode ? <span className="text-muted"> ({String(row.twilioErrorCode)})</span> : null}
                      </td>
                      <td className="max-w-44 truncate border-b border-hairline py-2 pr-3" title={String(row.reviewReason ?? row.reviewNote ?? "")}>
                        {String(row.reviewReason ?? "Not reported")}
                      </td>
                      <td className="border-b border-hairline py-2">
                        <button type="button" onClick={() => toggle(expanded, setExpanded, row.id)} className="underline">
                          {expanded.has(row.id) ? "hide" : `preview · ${row.previewSegments} seg`} {row.previewFrozen ? "· frozen" : "· draft"}
                        </button>
                      </td>
                    </tr>
                    {expanded.has(row.id) && (
                      <tr key={`${row.id}-preview`}>
                        <td colSpan={8} className="border-b border-hairline bg-surface2 px-3 py-2">
                          <pre className="whitespace-pre-wrap text-[13px]">{row.previewBody}</pre>
                          <p className="mt-1 text-[12px] text-muted">
                            {row.previewEncoding} · {row.previewSegments} segment{row.previewSegments === 1 ? "" : "s"} ·{" "}
                            {row.previewFrozen ? "frozen at approval, this exact text is sent" : "draft preview, frozen at approval"}
                          </p>
                        </td>
                      </tr>
                    )}
                  </Fragment>
                ))}
              </tbody>
            </table>
          </div>
          <div className="mt-2 flex items-center gap-2">
            <button type="button" disabled={page <= 1} onClick={() => void loadRecipients(page - 1)} className="ios-press h-9 rounded-xl bg-surface2 px-4 text-[14px] font-semibold disabled:opacity-50">
              Prev
            </button>
            <span className="text-[13px] text-muted">Page {page}</span>
            <button type="button" disabled={!hasMore} onClick={() => void loadRecipients(page + 1)} className="ios-press h-9 rounded-xl bg-surface2 px-4 text-[14px] font-semibold disabled:opacity-50">
              Next
            </button>
          </div>
        </section>
      </div>

      <BottomSheet open={showSend} onClose={() => setShowSend(false)} label="Confirm live send">
        <p className="text-center text-[17px] font-semibold text-danger">LIVE send, real customer SMS</p>
        <div className="mt-3 rounded-2xl bg-surface2 p-3 text-[14px]">
          <p><b>{detail.pendingSendable}</b> recipients will be sent.</p>
          <p className="mt-1 text-muted">
            Ready {counts.ready} · Review {counts.review} (never sent) · Excluded {counts.excluded} · Skipped {counts.skippedSuppressed}
          </p>
          <p className="mt-1 text-muted [overflow-wrap:anywhere]">Offer ends {campaign.offerExpiresAt ? new Date(String(campaign.offerExpiresAt)).toLocaleString("en-CA") : "Not reported"}</p>
          {!detail.liveCampaignsEnabled && (
            <p className="mt-1 font-semibold text-danger">Live sending is disabled by server configuration. This will be refused.</p>
          )}
        </div>
        <p className="mt-3 text-center text-[14px]">Type <b>SEND {detail.pendingSendable}</b> to confirm.</p>
        <input
          value={confirmation}
          onChange={(e) => setConfirmation(e.target.value)}
          placeholder={`SEND ${detail.pendingSendable}`}
          className="mt-2 h-12 w-full rounded-2xl bg-surface2 px-4 text-center text-[16px]"
        />
        <div className="mt-4 flex gap-2 pb-2">
          <button type="button" onClick={() => setShowSend(false)} className="ios-press h-[50px] flex-1 rounded-2xl bg-surface2 text-[17px] font-semibold">
            Cancel
          </button>
          <button
            type="button"
            onClick={() => void startLive()}
            disabled={busy !== null || confirmation.trim() !== `SEND ${detail.pendingSendable}`}
            className="ios-press h-[50px] flex-1 rounded-2xl bg-danger text-[17px] font-semibold text-white disabled:opacity-60"
          >
            {busy === "start" ? "Starting…" : "Send live"}
          </button>
        </div>
      </BottomSheet>
      <ToastPill message={toast} />
    </div>
  );
}

