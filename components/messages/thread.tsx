"use client";

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { ArrowDown, ChevronLeft, Ellipsis, ListChecks, Trash2, X } from "lucide-react";
import { applyGlobalBadge } from "@/lib/client/push";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ActiveCall } from "@/components/calls/active-call";
import { CallButton } from "@/components/calls/call-button";
import { CallModePicker } from "@/components/calls/mode-picker";
import { Composer } from "@/components/messages/composer";
import { ContactSheet } from "@/components/messages/contact-sheet";
import { MessageBubble, isPending, itemId, type PendingMessage, type ThreadItem } from "@/components/messages/message-bubble";
import { Avatar } from "@/components/ui/avatar";
import { BottomSheet } from "@/components/ui/bottom-sheet";
import { ToastPill, useToastMessage } from "@/components/ui/toast";
import { useCellularCall } from "@/hooks/use-cellular-call";
import { useKeyboardOffset } from "@/hooks/use-keyboard-offset";
import { useRefresh } from "@/hooks/use-refresh";
import { useOnline } from "@/hooks/use-online";
import { useVoiceCall } from "@/hooks/use-voice-call";
import { usePushRefresh } from "@/hooks/use-push-refresh";
import { useVisibilityPoll } from "@/hooks/use-visibility-poll";
import { ApiError, api } from "@/lib/client/api";
import { withBusiness, workspacePath } from "@/lib/business/paths";
import { formatDateLabel, calendarDay } from "@/lib/time";
import { getPreferredCallMode, setPreferredCallMode, type CallModePreference } from "@/lib/voice/call-mode";
import type { MessageDto } from "@/lib/messages/types";

type ConversationHeader = {
  id: string;
  displayName: string | null;
  phone: string;
  phoneDisplay: string;
  optedOut: boolean;
  assignedToUserId?: string | null;
  assignedToName?: string | null;
  status?: string | null;
};

export function ThreadView({
  businessSlug,
  businessName,
  callerIdDisplay,
  conversation,
  initialMessages,
  initialRevision,
  maxSegments,
  liveSend,
  voiceEnabled,
  canDelete = false,
  embedded = false,
}: {
  businessSlug: string;
  businessName: string;
  callerIdDisplay: string | null;
  conversation: ConversationHeader;
  initialMessages: MessageDto[];
  initialRevision?: string;
  maxSegments: number;
  liveSend: boolean;
  voiceEnabled: boolean;
  /** Hard deletes are owner/admin-only (server-enforced); hide the affordances otherwise. */
  canDelete?: boolean;
  /** Desktop split-pane: fill the thread column instead of a centered screen. */
  embedded?: boolean;
}) {
  useKeyboardOffset();
  const online = useOnline();
  const router = useRouter();
  const [header, setHeader] = useState(conversation);
  const [items, setItems] = useState<MessageDto[]>(initialMessages);
  const [pending, setPending] = useState<PendingMessage[]>([]);
  const [sendError, setSendError] = useState<string | null>(null);
  const [sheetOpen, setSheetOpen] = useState(false);
  const [newCount, setNewCount] = useState(0);
  const [scrolledUp, setScrolledUp] = useState(false);
  const [selecting, setSelecting] = useState(false);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [confirmSingle, setConfirmSingle] = useState<MessageDto | null>(null);
  const [confirmBulk, setConfirmBulk] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [gone, setGone] = useState(false);
  const { message: toast, show: showToast } = useToastMessage();
  const scroller = useRef<HTMLDivElement>(null);
  const atBottom = useRef(true);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [hasOlder, setHasOlder] = useState(initialMessages.length >= 50);
  const pendingScrollAdjustRef = useRef<number | null>(null);
  const scrollRafRef = useRef<number | null>(null);
  const atBottomRef = useRef(true);
  const scrolledUpRef = useRef(false);
  const sendingRef = useRef(false);
  const revision = useRef(initialRevision);
  /* Animation bookkeeping; mutated only inside callbacks, never during render. */
  const [knownIds] = useState(() => new Set(initialMessages.map((message) => message.id)));
  const [freshIds, setFreshIds] = useState(() => new Set<string>());

  const title = header.displayName || header.phoneDisplay;
  const voice = useVoiceCall(businessSlug);
  const { start: startVoice, end: endVoice, reset: resetVoice, toggleMute, toggleSpeaker, sendDigits } = voice;
  const cellular = useCellularCall(businessSlug);
  const [modePickerOpen, setModePickerOpen] = useState(false);
  const callActive = voice.state.phase !== "idle" || cellular.state.phase !== "idle";
  const activeCallMode = cellular.state.phase !== "idle" ? "cellular" : voice.state.phase !== "idle" ? "browser" : null;
  const startInMode = useCallback(
    (mode: CallModePreference) => {
      if (!voiceEnabled || voice.state.phase !== "idle" || cellular.state.phase !== "idle") return;
      if (mode === "cellular") {
        void cellular.start({ conversationId: header.id });
      } else {
        void startVoice({ conversationId: header.id, toE164: header.phone });
      }
    },
    [voiceEnabled, voice.state.phase, cellular, startVoice, header.id, header.phone],
  );
  const startCall = useCallback(() => {
    if (!voiceEnabled || voice.state.phase !== "idle" || cellular.state.phase !== "idle") return;
    const preferred = getPreferredCallMode();
    if (!preferred) {
      setModePickerOpen(true);
      return;
    }
    startInMode(preferred);
  }, [voiceEnabled, voice.state.phase, cellular.state.phase, startInMode]);
  const pickMode = useCallback(
    (mode: CallModePreference, remember: boolean) => {
      setModePickerOpen(false);
      if (remember) setPreferredCallMode(mode);
      startInMode(mode);
    },
    [startInMode],
  );

  useEffect(() => {
    document.title = `${title} · Business Phone Inbox`;
  }, [title]);

  const all: ThreadItem[] = useMemo(() => {
    const merged: ThreadItem[] = [...items, ...pending];
    merged.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
    return merged;
  }, [items, pending]);

  const grouped = useMemo(() => groupMessages(all), [all]);

  /* Latest outgoing message (server or optimistic) owns the status line. */
  const latestOutboundId = latestOutboundIdOf(all);

  const scrollToBottom = useCallback((smooth: boolean) => {
    const el = scroller.current;
    if (!el) return;
    el.scrollTo({ top: el.scrollHeight, behavior: smooth ? "smooth" : "auto" });
    atBottom.current = true;
    setNewCount(0);
    setScrolledUp(false);
  }, []);

  useEffect(() => {
    const el = scroller.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, []);

  const refresh = useRefresh(async (signal) => {
    if (gone) return;
    let data: { items?: MessageDto[]; unchanged?: boolean; revision: string; globalUnreadCount?: number };
    try {
      const params = new URLSearchParams();
      if (revision.current) params.set("revision", revision.current);
      data = await api(withBusiness(businessSlug, `/api/conversations/${header.id}/messages?${params}`), { signal });
    } catch (error) {
      if (signal.aborted) return;
      if (error instanceof ApiError && error.status === 404) setGone(true);
      return;
    }
    if (signal.aborted) return;
    revision.current = data.revision;
    if (data.globalUnreadCount !== undefined) void applyGlobalBadge(data.globalUnreadCount);
    if (data.unchanged || !data.items) return;
    const incoming = data.items;
    const fresh = incoming.map((message) => message.id).filter((id) => !knownIds.has(id));
    setFreshIds(new Set(fresh));
    {

      // Full window replaces: drops messages deleted on another device.
      const ids = new Set(incoming.map((message) => message.id));
      knownIds.clear();
      for (const id of ids) knownIds.add(id);
      setItems(incoming);
      // Prune selections for messages that no longer exist.
      setSelectedIds((current) => {
        if (current.size === 0) return current;
        const next = new Set([...current].filter((id) => ids.has(id)));
        return next.size === current.size ? current : next;
      });
    }
    if (atBottom.current) {
      requestAnimationFrame(() => {
        const el = scroller.current;
        if (el) el.scrollTop = el.scrollHeight;
      });
    } else if (fresh.length > 0) {
      /* Count genuinely new arrivals only; status refetches resend known ids. */
      setNewCount((count) => count + fresh.length);
    }
  }, `${businessSlug}:${header.id}`);

  useLayoutEffect(() => {
    const delta = pendingScrollAdjustRef.current;
    if (delta === null) return;
    pendingScrollAdjustRef.current = null;
    const el = scroller.current;
    if (el) {
      el.scrollTop = el.scrollHeight - delta;
    }
  }, [items]);

  const loadOlder = useCallback(async () => {
    if (loadingOlder || !hasOlder || items.length === 0) return;
    const oldest = items[0];
    const el = scroller.current;
    const prevHeight = el ? el.scrollHeight - el.scrollTop : 0;
    setLoadingOlder(true);
    try {
      const params = new URLSearchParams({ before: oldest.createdAt });
      const data = await api<{ items?: MessageDto[] }>(
        withBusiness(businessSlug, `/api/conversations/${header.id}/messages?${params}`),
      );
      const older = data.items ?? [];
      if (older.length < 50) setHasOlder(false);
      if (older.length > 0) {
        pendingScrollAdjustRef.current = prevHeight;
        setItems((current) => {
          const seen = new Set(current.map((m) => m.id));
          const merged = [...older.filter((m) => !seen.has(m.id)), ...current];
          merged.forEach((m) => knownIds.add(m.id));
          return merged;
        });
      }
    } catch {
      // Keep current scroll and messages intact on transient error.
    } finally {
      setLoadingOlder(false);
    }
  }, [loadingOlder, hasOlder, items, businessSlug, header.id, knownIds]);

  useVisibilityPoll(refresh, undefined, { immediate: false });
  usePushRefresh(() => void refresh(), header.id);

  const send = useCallback(
    async (body: string, attachmentIds: string[] = []) => {
      /* Single-flight: a double-tap must never issue two SMS requests.
         Throwing (vs. returning) keeps the composer from clearing kept text. */
      if (sendingRef.current) throw new Error("A message is already sending.");
      sendingRef.current = true;
      const clientRequestId = crypto.randomUUID();
      const optimistic: PendingMessage = {
        pending: true,
        clientRequestId,
        body,
        numMedia: attachmentIds.length,
        createdAt: new Date().toISOString(),
        delivery: "sending",
        error: null,
      };
      setSendError(null);
      setPending((current) => [...current, optimistic]);
      requestAnimationFrame(() => {
        const el = scroller.current;
        if (el) el.scrollTop = el.scrollHeight;
      });
      try {
        /* One request per tap: the clientRequestId makes retries idempotent server-side. */
        const result = await api<{ message?: MessageDto }>(withBusiness(businessSlug, "/api/messages/send"), {
          method: "POST",
          body: JSON.stringify({ conversationId: header.id, body, clientRequestId, attachmentIds }),
        });
        if (result.message) {
          const confirmed = result.message;
          knownIds.add(confirmed.id);
          setItems((current) => (current.some((m) => m.id === confirmed.id) ? current : [...current, confirmed]));
          setPending((current) => current.filter((item) => item.clientRequestId !== clientRequestId));
        } else {
          setPending((current) => current.filter((item) => item.clientRequestId !== clientRequestId));
          await refresh();
        }
        requestAnimationFrame(() => {
          const el = scroller.current;
          if (el && atBottomRef.current) el.scrollTop = el.scrollHeight;
        });
      } catch (error) {
        const message = error instanceof Error ? error.message : "Could not send.";
        setPending((current) =>
          current.map((item) => (item.clientRequestId === clientRequestId ? { ...item, delivery: "failed", error: message } : item)),
        );
        setSendError(message);
        throw error;
      } finally {
        sendingRef.current = false;
      }
    },
    [businessSlug, header.id, knownIds, refresh],
  );

  const retry = useCallback(
    (body: string) => {
      if (sendingRef.current) return;
      /* Drop the failed optimistic bubble; a fresh send gets a new idempotency key. */
      setPending((current) => current.filter((item) => !(item.delivery === "failed" && item.body === body)));
      setSendError(null);
      void send(body).catch(() => {});
    },
    [send],
  );

  const toggleSelect = useCallback((id: string) => {
    setSelectedIds((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }, []);

  const exitSelecting = useCallback(() => {
    setSelecting(false);
    setSelectedIds(new Set());
  }, []);

  /* Stable callbacks keep the memo'd bubbles from re-rendering wholesale. */
  const requestDeleteSingle = useCallback((message: MessageDto) => setConfirmSingle(message), []);

  async function deleteSingleConfirmed() {
    if (!confirmSingle || deleting) return;
    setDeleting(true);
    try {
      await api(withBusiness(businessSlug, `/api/conversations/${header.id}/messages/${confirmSingle.id}`), { method: "DELETE" });
      const id = confirmSingle.id;
      setItems((current) => current.filter((message) => message.id !== id));
      knownIds.delete(id);
      setConfirmSingle(null);
      showToast("Message deleted");
    } catch {
      setSendError("Could not delete the message.");
      setConfirmSingle(null);
      // Resync: a partial failure must not leave a stale thread behind.
      void refresh();
    } finally {
      setDeleting(false);
    }
  }

  async function deleteBulkConfirmed() {
    if (selectedIds.size === 0 || deleting) return;
    setDeleting(true);
    try {
      const ids = [...selectedIds];
      await api(withBusiness(businessSlug, `/api/conversations/${header.id}/messages`), {
        method: "DELETE",
        body: JSON.stringify({ messageIds: ids }),
      });
      const goneIds = new Set(ids);
      setItems((current) => current.filter((message) => !goneIds.has(message.id)));
      for (const id of ids) knownIds.delete(id);
      setConfirmBulk(false);
      exitSelecting();
      showToast(ids.length === 1 ? "Message deleted" : `${ids.length} messages deleted`);
    } catch {
      setSendError("Could not delete the messages.");
      setConfirmBulk(false);
      // Resync: a partial failure must not leave a stale thread behind.
      void refresh();
    } finally {
      setDeleting(false);
    }
  }

  const dismissPending = useCallback((clientRequestId: string) => {
    setPending((current) => current.filter((item) => item.clientRequestId !== clientRequestId));
    setSendError(null);
  }, []);

  if (gone) {
    return (
      <div
        className={embedded ? "flex h-[100dvh] w-full flex-col items-center justify-center px-8 text-center lg:h-full" : "screen-wide flex h-[100dvh] flex-col items-center justify-center px-8 text-center"}
        style={{ paddingTop: "var(--sat)" }}
      >
        <p className="text-[19px] font-semibold">Conversation deleted</p>
        <p className="mt-1.5 max-w-[280px] text-[15px] leading-snug text-muted">
          It was deleted on another device.
        </p>
        <Link
          href={workspacePath(businessSlug, "/inbox")}
          className="ios-press mt-6 inline-flex h-12 items-center justify-center rounded-2xl bg-brand px-6 text-[17px] font-semibold text-white"
        >
          Back to Messages
        </Link>
      </div>
    );
  }

  return (
    <div className={embedded ? "relative flex h-[100dvh] w-full min-h-0 flex-col lg:h-full" : "screen-wide relative flex h-[100dvh] flex-col"} style={{ paddingTop: "var(--sat)" }}>
      <header className="glass-nav z-10">
        <div className="thread-column flex items-center gap-1.5 px-3 py-2.5">
          {selecting ? (
            <>
              <button
                type="button"
                onClick={exitSelecting}
                aria-label="Cancel selection"
                className="ios-press chrome-press flex h-11 w-11 shrink-0 items-center justify-center rounded-full text-brand"
              >
                <X className="h-6 w-6" strokeWidth={2.25} />
              </button>
              <span className="min-w-0 flex-1 text-center text-[16px] font-semibold">
                {selectedIds.size === 0 ? "Select messages" : `${selectedIds.size} selected`}
              </span>
              {canDelete ? (
                <button
                  type="button"
                  onClick={() => setConfirmBulk(true)}
                  disabled={selectedIds.size === 0 || deleting}
                  aria-label="Delete selected messages"
                  className="ios-press chrome-press flex h-11 w-11 shrink-0 items-center justify-center rounded-full text-danger disabled:opacity-40"
                >
                  <Trash2 className="h-[22px] w-[22px]" strokeWidth={2} />
                </button>
              ) : null}
            </>
          ) : (
            <>
              <Link
                href={workspacePath(businessSlug, "/inbox")}
                aria-label="Back to Messages"
                className="ios-press chrome-press flex h-11 w-11 shrink-0 items-center justify-center rounded-full text-brand"
              >
                <ChevronLeft className="h-7 w-7" strokeWidth={2.25} />
              </Link>
              <button
                type="button"
                onClick={() => setSheetOpen(true)}
                aria-label={`Conversation details for ${title}`}
                className="ios-press flex min-w-0 flex-1 items-center gap-2.5 rounded-2xl px-1 py-1 text-left"
              >
                <Avatar seed={header.phone} name={header.displayName} size={34} label="" />
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-[16px] font-semibold leading-tight">{title}</span>
                  <span className="block truncate text-[12px] leading-tight text-muted">
                    {businessName}
                    {header.displayName ? ` · ${header.phoneDisplay}` : ""}
                    {header.status && header.status !== "open" ? (
                      <span className="ml-1.5 rounded-full bg-brand-soft px-1.5 py-px text-[10.5px] font-semibold text-brand capitalize">{header.status}</span>
                    ) : null}
                    {header.assignedToUserId ? (
                      <span className="ml-1.5 rounded-full bg-surface2 px-1.5 py-px text-[10.5px] font-medium text-muted">
                        {header.assignedToName ? `Assigned: ${header.assignedToName}` : "Assigned"}
                      </span>
                    ) : null}
                  </span>
                </span>
              </button>
              <CallButton
                onCall={startCall}
                disabled={!voiceEnabled || callActive}
                disabledReason={callActive ? "A call is already active" : "Voice calling is turned off"}
              />
              <button
                type="button"
                onClick={() => setSelecting(true)}
                aria-label="Select messages"
                className="ios-press chrome-press flex h-11 w-11 shrink-0 items-center justify-center rounded-full text-ink"
              >
                <ListChecks className="h-[22px] w-[22px]" strokeWidth={2} />
              </button>
              <button
                type="button"
                onClick={() => setSheetOpen(true)}
                aria-label="Conversation options"
                className="ios-press chrome-press flex h-11 w-11 shrink-0 items-center justify-center rounded-full text-ink"
              >
                <Ellipsis className="h-[22px] w-[22px]" strokeWidth={2} />
              </button>
            </>
          )}
        </div>
      </header>

      {!liveSend ? (
        <p role="note" className="z-10 bg-surface px-4 py-1.5 text-center text-[12px] font-medium text-muted">
          Live sending is off, replies stay in this app only.
        </p>
      ) : null}

      <div
        ref={scroller}
        className="smooth-scroll flex-1 overflow-y-auto"
        onScroll={() => {
          if (scrollRafRef.current !== null) return;
          scrollRafRef.current = window.requestAnimationFrame(() => {
            scrollRafRef.current = null;
            const el = scroller.current;
            if (!el) return;
            const bottom = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
            const nextScrolledUp = !bottom && el.scrollTop > 320;
            atBottom.current = bottom;
            atBottomRef.current = bottom;
            if (nextScrolledUp !== scrolledUpRef.current) {
              scrolledUpRef.current = nextScrolledUp;
              setScrolledUp(nextScrolledUp);
            }
            if (bottom) setNewCount((c) => (c === 0 ? c : 0));
          });
        }}
      >
        <div className="thread-column px-4 pb-5 pt-2">
          {hasOlder && grouped.length > 0 ? (
            <div className="mb-3 flex justify-center">
              <button
                type="button"
                disabled={loadingOlder}
                onClick={() => void loadOlder()}
                className="ios-press rounded-full bg-surface px-4 py-2 text-[13px] font-semibold text-brand ring-1 ring-hairline disabled:opacity-50"
              >
                {loadingOlder ? "Loading earlier messages…" : "Load earlier messages"}
              </button>
            </div>
          ) : null}
          {grouped.length === 0 ? (
            <p className="px-8 py-16 text-center text-[15px] leading-snug text-muted">
              No messages here. Cleared threads stay in the inbox until you delete the conversation.
            </p>
          ) : (
            grouped.map((entry) =>
              entry.type === "date" ? (
                <p key={entry.key} className="mb-2 mt-5 text-center text-[12px] font-medium text-faint">
                  {entry.label}
                </p>
              ) : (
                <MessageBubble
                  key={itemId(entry.item)}
                  item={entry.item}
                  grouped={entry.grouped}
                  showStatus={itemId(entry.item) === latestOutboundId}
                  enter={isPending(entry.item) || freshIds.has(itemId(entry.item))}
                  onRetry={retry}
                  onDelete={canDelete ? requestDeleteSingle : undefined}
                  onDismissPending={dismissPending}
                  selecting={selecting}
                  selected={!isPending(entry.item) && selectedIds.has(entry.item.id)}
                  onToggleSelect={toggleSelect}
                />
              ),
            )
          )}
        </div>
      </div>

      {newCount > 0 ? (
        <div className="pointer-events-none absolute inset-x-0 bottom-32 z-10 flex justify-center">
          <button
            type="button"
            onClick={() => scrollToBottom(true)}
            className="pill-pop pointer-events-auto flex h-10 items-center gap-1.5 rounded-full bg-brand pl-3.5 pr-4 text-[14px] font-semibold text-white"
            style={{ boxShadow: "var(--pill-shadow)" }}
          >
            <ArrowDown className="h-4 w-4" strokeWidth={2.5} aria-hidden />
            {newCount === 1 ? "New message" : `${newCount} new messages`}
          </button>
        </div>
      ) : scrolledUp ? (
        <div className="pointer-events-none absolute inset-x-0 bottom-32 z-10 flex justify-center">
          <button
            type="button"
            onClick={() => scrollToBottom(true)}
            aria-label="Scroll to latest message"
            className="pill-pop glass-float pointer-events-auto flex h-11 w-11 items-center justify-center rounded-full text-brand"
          >
            <ArrowDown className="h-5 w-5" strokeWidth={2.5} aria-hidden />
          </button>
        </div>
      ) : null}

      {sendError ? (
        <div className="thread-column px-4 pb-2" role="alert">
          <p className="text-[13px] font-medium text-danger">{sendError}</p>
        </div>
      ) : null}

      {selecting ? (
        <div className="thread-column px-4 pb-[calc(var(--sab)+12px)] pt-2">
          {canDelete ? (
          <button
            type="button"
            onClick={() => setConfirmBulk(true)}
            disabled={selectedIds.size === 0 || deleting}
            className="ios-press flex h-[50px] w-full items-center justify-center gap-2 rounded-2xl bg-danger text-[17px] font-semibold text-white disabled:opacity-50"
          >
            <Trash2 className="h-[18px] w-[18px]" aria-hidden />
            {selectedIds.size === 0 ? "Delete" : `Delete ${selectedIds.size} message${selectedIds.size === 1 ? "" : "s"}`}
          </button>
          ) : null}
        </div>
      ) : (
        <Composer
          businessSlug={businessSlug}
          conversationId={header.id}
          offline={!online}
          optedOut={header.optedOut}
          maxSegments={maxSegments}
          onSend={send}
        />
      )}

      <ContactSheet
        open={sheetOpen}
        onClose={() => setSheetOpen(false)}
        businessSlug={businessSlug}
        conversationId={header.id}
        displayName={header.displayName}
        phone={header.phone}
        phoneDisplay={header.phoneDisplay}
        voiceEnabled={voiceEnabled}
        onCall={() => {
          setSheetOpen(false);
          startCall();
        }}
        onNameSaved={(name) => setHeader((current) => ({ ...current, displayName: name }))}
        onCleared={() => {
          setItems([]);
          knownIds.clear();
          setFreshIds(new Set());
          setSelectedIds(new Set());
          showToast("Messages cleared");
        }}
        onDeleted={() => router.push("/")}
        canDelete={canDelete}
      />

      <BottomSheet open={confirmSingle !== null} onClose={() => setConfirmSingle(null)} label="Delete message">
        <p className="text-center text-[17px] font-semibold">Delete this message?</p>
        <p className="mt-1.5 text-center text-[15px] leading-snug text-muted">
          It will be removed for both operators. This cannot be undone.
        </p>
        <div className="mt-4 flex gap-2 pb-2">
          <button
            type="button"
            onClick={() => setConfirmSingle(null)}
            className="ios-press h-[50px] flex-1 rounded-2xl bg-surface2 text-[17px] font-semibold"
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={() => void deleteSingleConfirmed()}
            disabled={deleting}
            className="ios-press h-[50px] flex-1 rounded-2xl bg-danger text-[17px] font-semibold text-white disabled:opacity-60"
          >
            {deleting ? "Deleting…" : "Delete"}
          </button>
        </div>
      </BottomSheet>

      <BottomSheet open={confirmBulk} onClose={() => setConfirmBulk(false)} label="Delete messages">
        <p className="text-center text-[17px] font-semibold">
          Delete {selectedIds.size} message{selectedIds.size === 1 ? "" : "s"}?
        </p>
        <p className="mt-1.5 text-center text-[15px] leading-snug text-muted">
          They will be removed for both operators. This cannot be undone.
        </p>
        <div className="mt-4 flex gap-2 pb-2">
          <button
            type="button"
            onClick={() => setConfirmBulk(false)}
            className="ios-press h-[50px] flex-1 rounded-2xl bg-surface2 text-[17px] font-semibold"
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={() => void deleteBulkConfirmed()}
            disabled={deleting}
            className="ios-press h-[50px] flex-1 rounded-2xl bg-danger text-[17px] font-semibold text-white disabled:opacity-60"
          >
            {deleting ? "Deleting…" : "Delete"}
          </button>
        </div>
      </BottomSheet>
      <ToastPill message={toast} />
      {activeCallMode === "cellular" ? (
        <ActiveCall
          displayName={header.displayName}
          phoneDisplay={header.phoneDisplay}
          phone={header.phone}
          businessName={businessName}
          callerIdDisplay={callerIdDisplay}
          call={cellular.state}
          mode="cellular"
          onToggleMute={() => {}}
          onToggleSpeaker={() => {}}
          onSendDigits={() => {}}
          onEnd={() => cellular.end()}
          onDismiss={() => cellular.reset()}
        />
      ) : activeCallMode === "browser" ? (
        <ActiveCall
          displayName={header.displayName}
          phoneDisplay={header.phoneDisplay}
          phone={header.phone}
          businessName={businessName}
          callerIdDisplay={callerIdDisplay}
          call={voice.state}
          mode="browser"
          onToggleMute={toggleMute}
          onToggleSpeaker={() => void toggleSpeaker()}
          onSendDigits={sendDigits}
          onEnd={() => endVoice()}
          onDismiss={resetVoice}
        />
      ) : null}
      <CallModePicker
        open={modePickerOpen}
        onClose={() => setModePickerOpen(false)}
        onPick={pickMode}
        businessName={businessName}
        callerIdDisplay={callerIdDisplay}
      />
    </div>
  );
}

function latestOutboundIdOf(items: ThreadItem[]) {
  for (let i = items.length - 1; i >= 0; i -= 1) {
    const item = items[i];
    if (isPending(item) || item.direction === "outbound") return itemId(item);
  }
  return null;
}

function groupMessages(items: ThreadItem[]) {
  const out: Array<{ type: "date"; key: string; label: string } | { type: "msg"; item: ThreadItem; grouped: boolean }> = [];
  let lastDay = "";
  let lastDir: string | null = null;
  let lastTime = 0;
  for (const item of items) {
    const outbound = isPending(item) || item.direction === "outbound";
    const dir = outbound ? "outbound" : "inbound";
    const created = new Date(item.createdAt);
    const day = calendarDay(created);
    if (day !== lastDay) {
      out.push({ type: "date", key: day, label: formatDateLabel(created) });
      lastDay = day;
      lastDir = null;
    }
    const grouped = lastDir === dir && created.getTime() - lastTime < 2 * 60_000;
    out.push({ type: "msg", item, grouped });
    lastDir = dir;
    lastTime = created.getTime();
  }
  return out;
}
