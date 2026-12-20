"use client";

import Link from "next/link";
import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Check, CloudOff, MessageSquare, Phone, Settings, SquarePen, Trash2 } from "lucide-react";
import { ActiveCall } from "@/components/calls/active-call";
import { Dialer } from "@/components/calls/dialer";
import { CallModePicker } from "@/components/calls/mode-picker";
import { InstallBanner } from "@/components/pwa/install-banner";
import { Avatar } from "@/components/ui/avatar";
import { BottomSheet } from "@/components/ui/bottom-sheet";
import { SearchField } from "@/components/ui/search-field";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { ToastPill, useToastMessage } from "@/components/ui/toast";
import { useRefresh } from "@/hooks/use-refresh";
import type { InboxCursor } from "@/lib/messages/queries";
import { useCellularCall } from "@/hooks/use-cellular-call";
import { useOnline } from "@/hooks/use-online";
import { usePushRefresh } from "@/hooks/use-push-refresh";
import { useVisibilityPoll } from "@/hooks/use-visibility-poll";
import { useVoiceCall } from "@/hooks/use-voice-call";
import { WorkspaceSwitcher } from "@/components/workspace/switcher";
import { applyGlobalBadge } from "@/lib/client/push";
import { ensureWorkspaceCacheScope } from "@/lib/client/workspace-cache";
import { api } from "@/lib/client/api";
import { withBusiness, workspacePath } from "@/lib/business/paths";
import { formatPhoneDisplay } from "@/lib/phone";
import { getPreferredCallMode, setPreferredCallMode, type CallModePreference } from "@/lib/voice/call-mode";
import { formatInboxTime } from "@/lib/time";
import type { InboxItem } from "@/lib/messages/types";

type Filter = "all" | "unread";

export function InboxView({
  businessSlug,
  businessName,
  memberships,
  initialItems,
  initialUnread,
  initialNextCursor = null,
  allowNewOutbound,
  voiceEnabled = false,
  callerIdDisplay = null,
  embedded = false,
  activeConversationId = null,
  canDelete = false,
  setupBanner = null,
}: {
  businessSlug: string;
  businessName: string;
  memberships: Array<{ slug: string; name: string }>;
  initialItems: InboxItem[];
  initialUnread: number;
  initialNextCursor?: InboxCursor | null;
  allowNewOutbound: boolean;
  voiceEnabled?: boolean;
  callerIdDisplay?: string | null;
  /** Desktop split-pane: fill the list column instead of a centered phone-width screen. */
  embedded?: boolean;
  activeConversationId?: string | null;
  /** Hard deletes are owner/admin-only (server-enforced). */
  canDelete?: boolean;
  /** Optional calm admin banner when Twilio setup is paused or unconfigured. */
  setupBanner?: React.ReactNode;
}) {
  const [items, setItems] = useState(initialItems);
  const [nextCursor, setNextCursor] = useState(initialNextCursor);
  const [loadingMore, setLoadingMore] = useState(false);
  const pages = useRef(1);
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<Filter>("all");
  const [unreadCount, setUnreadCount] = useState(initialUnread);
  const [error, setError] = useState<string | null>(null);
  const [editing, setEditing] = useState(false);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const { message: toast, show: showToast } = useToastMessage();
  const online = useOnline();
  const voice = useVoiceCall(businessSlug);
  const cellular = useCellularCall(businessSlug);
  const [dialerOpen, setDialerOpen] = useState(false);
  const [dialerKey, setDialerKey] = useState(0);
  const [modePickerOpen, setModePickerOpen] = useState(false);
  const [pendingDial, setPendingDial] = useState<{ e164: string; displayName: string | null; conversationId: string } | null>(null);
  const [dialing, setDialing] = useState(false);
  const [dialError, setDialError] = useState<string | null>(null);
  /* Stable instance stores (never read during render): animation bookkeeping. */
  const [knownIds] = useState(() => new Set(initialItems.map((item) => item.id)));
  const [freshIds, setFreshIds] = useState(() => new Set<string>());

  const refresh = useRefresh(async (signal) => {
    try {
      const data = await api<{ items: InboxItem[]; unreadCount: number; globalUnreadCount: number; nextCursor: InboxCursor | null }>(
        withBusiness(
          businessSlug,
          `/api/conversations?${new URLSearchParams({
            q: query.trim(),
            unread: filter === "unread" ? "1" : "0",
          })}`,
        ),
        { signal },
      );
      // Refresh every page the operator has opened, preserving access to older
      // threads without letting a poll silently collapse a long inbox.
      for (let page = 1; page < pages.current && data.nextCursor; page++) {
        const more = await api<{ items: InboxItem[]; nextCursor: InboxCursor | null }>(withBusiness(businessSlug,
          `/api/conversations?${new URLSearchParams({ q: query.trim(), unread: filter === "unread" ? "1" : "0", cursor: JSON.stringify(data.nextCursor) })}`), { signal });
        data.items.push(...more.items); data.nextCursor = more.nextCursor;
      }
      if (signal.aborted) return;
      data.items = [...new Map(data.items.map((item) => [item.id, item])).values()];
      setNextCursor(data.nextCursor);
      const fresh = data.items.map((item) => item.id).filter((id) => !knownIds.has(id));
      for (const id of fresh) knownIds.add(id);
      if (fresh.length > 0) {
        setFreshIds((current) => new Set([...current, ...fresh]));
      }
      setItems(data.items);
      setUnreadCount(data.unreadCount);
      void applyGlobalBadge(data.globalUnreadCount);
      setError(null);
      // Drop selections for conversations deleted on another device.
      setSelectedIds((current) => {
        if (current.size === 0) return current;
        const ids = new Set(data.items.map((item) => item.id));
        const next = new Set([...current].filter((id) => ids.has(id)));
        return next.size === current.size ? current : next;
      });
    } catch {
      if (signal.aborted) return;
      setError("Couldn't refresh messages. Check your connection.");
    }
  }, `${businessSlug}:${query}:${filter}`);

  useEffect(() => {
    ensureWorkspaceCacheScope(businessSlug);
  }, [businessSlug]);

  useVisibilityPoll(refresh, undefined, { immediate: false });
  usePushRefresh(() => void refresh());

  async function loadMore() {
    if (!nextCursor || loadingMore) return;
    setLoadingMore(true);
    pages.current += 1;
    try { await refresh(); } finally { setLoadingMore(false); }
  }

  const toggleSelect = useCallback((id: string) => {
    setSelectedIds((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }, []);

  async function deleteSelectedConfirmed() {
    if (selectedIds.size === 0 || deleting) return;
    setDeleting(true);
    try {
      const ids = [...selectedIds];
      await api(withBusiness(businessSlug, "/api/conversations"), { method: "DELETE", body: JSON.stringify({ ids }) });
      for (const id of ids) knownIds.delete(id);
      setSelectedIds(new Set());
      setConfirmDelete(false);
      setEditing(false);
      showToast(ids.length === 1 ? "Conversation deleted" : `${ids.length} conversations deleted`);
      await refresh();
    } catch {
      setConfirmDelete(false);
      // Resync first (a partial delete still changed the list), then report.
      await refresh();
      setError("Could not delete the conversations. Tap to retry.");
    } finally {
      setDeleting(false);
    }
  }

  /* Debounced server refresh when the query or filter changes
     (the visibility poll already covers the initial mount). */
  const mounted = useRef(false);
  useEffect(() => {
    if (!mounted.current) {
      mounted.current = true;
      return;
    }
    pages.current = 1;
    const timer = window.setTimeout(() => void refresh(), 220);
    return () => window.clearTimeout(timer);
  }, [query, filter, refresh]);

  const callActive = voice.state.phase !== "idle" || cellular.state.phase !== "idle";
  const activeCallMode = cellular.state.phase !== "idle" ? "cellular" : voice.state.phase !== "idle" ? "browser" : null;
  const dialerDisabled = !voiceEnabled || !allowNewOutbound || callActive;
  const dialerDisabledReason = callActive
    ? "A call is already active"
    : !voiceEnabled
      ? "Voice calling is turned off"
      : !allowNewOutbound
        ? "New outbound calling is disabled"
        : null;

  const startDialInMode = useCallback(
    (mode: CallModePreference, target: { e164: string; conversationId: string }) => {
      if (voice.state.phase !== "idle" || cellular.state.phase !== "idle") return;
      if (mode === "cellular") {
        void cellular.start({ conversationId: target.conversationId });
      } else {
        void voice.start({ conversationId: target.conversationId, toE164: target.e164 });
      }
    },
    [voice, cellular],
  );

  const dial = useCallback(
    async (input: { e164: string; displayName: string | null }) => {
      if (!voiceEnabled || !allowNewOutbound || callActive || dialing) return;
      setDialing(true);
      setDialError(null);
      try {
        const created = await api<{ id: string }>(withBusiness(businessSlug, "/api/conversations"), {
          method: "POST",
          body: JSON.stringify({ phone: input.e164, confirm: true }),
        });
        if (input.displayName) {
          try {
            await api(withBusiness(businessSlug, `/api/conversations/${created.id}`), {
              method: "PATCH",
              body: JSON.stringify({ displayName: input.displayName }),
            });
          } catch {
            /* Name is optional: never block the call on a failed rename. */
          }
        }
        const target = { e164: input.e164, displayName: input.displayName, conversationId: created.id };
        setPendingDial(target);
        setDialerOpen(false);
        const preferred = getPreferredCallMode();
        if (!preferred) {
          setModePickerOpen(true);
        } else {
          startDialInMode(preferred, target);
        }
        void refresh();
      } catch (err) {
        setDialError(err instanceof Error ? err.message : "Could not start that call.");
      } finally {
        setDialing(false);
      }
    },
    [voiceEnabled, allowNewOutbound, callActive, dialing, businessSlug, refresh, startDialInMode],
  );

  const pickDialMode = useCallback(
    (mode: CallModePreference, remember: boolean) => {
      setModePickerOpen(false);
      if (remember) setPreferredCallMode(mode);
      if (pendingDial) startDialInMode(mode, pendingDial);
    },
    [pendingDial, startDialInMode],
  );

  /* Instant client-side filter so typing feels immediate. */
  const visible = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return items;
    const digits = query.replace(/[\s+()-]/g, "");
    return items.filter((item) => {
      const hay = `${item.displayName ?? ""} ${item.phone} ${item.phoneDisplay}`.toLowerCase();
      if (hay.includes(q)) return true;
      return digits.length > 0 && item.phone.includes(digits);
    });
  }, [items, query]);

  return (
    <div className={embedded ? "flex h-[calc(100dvh-57px-var(--sab))] w-full min-h-0 flex-col lg:h-full" : "screen-narrow flex h-[calc(100dvh-57px-var(--sab))] flex-col lg:h-[100dvh]"} style={{ paddingTop: "var(--sat)" }}>
      <header className="glass-nav z-10 px-4 pb-3 pt-3">
        <div className="flex items-center justify-between">
          <div>
            <h1 className="text-[32px] font-bold leading-tight tracking-[-0.01em]">Messages</h1>
            <WorkspaceSwitcher current={{ slug: businessSlug, name: businessName }} memberships={memberships} />
          </div>
          <div className="flex items-center gap-1">
            {editing ? (
              <button
                type="button"
                onClick={() => {
                  setEditing(false);
                  setSelectedIds(new Set());
                }}
                className="ios-press chrome-press flex h-11 items-center justify-center rounded-full px-3 text-[17px] font-medium text-brand"
              >
                Done
              </button>
            ) : (
              <>
                {items.length > 0 ? (
                  <button
                    type="button"
                    onClick={() => setEditing(true)}
                    aria-label="Edit conversations"
                    className="ios-press chrome-press flex h-11 items-center justify-center rounded-full px-3 text-[17px] font-medium text-brand"
                  >
                    Edit
                  </button>
                ) : null}
                {allowNewOutbound ? (
                  <Link
                    href={workspacePath(businessSlug, "/new")}
                    aria-label="New message"
                    className="ios-press chrome-press flex h-11 w-11 items-center justify-center rounded-full text-brand"
                  >
                    <SquarePen className="h-[22px] w-[22px]" strokeWidth={2} />
                  </Link>
                ) : null}
                <button
                  type="button"
                  onClick={() => {
                    setDialError(null);
                    setDialerKey((key) => key + 1);
                    setDialerOpen(true);
                  }}
                  disabled={dialerDisabled}
                  aria-label="Dial a number"
                  title={dialerDisabledReason ?? "Dial a number"}
                  className="ios-press chrome-press flex h-11 w-11 items-center justify-center rounded-full text-brand disabled:opacity-40"
                >
                  <Phone className="h-[22px] w-[22px]" strokeWidth={2} />
                </button>
                <Link
                  href={workspacePath(businessSlug, "/settings")}
                  aria-label="Settings"
                  className="ios-press chrome-press flex h-11 w-11 items-center justify-center rounded-full text-ink"
                >
                  <Settings className="h-[22px] w-[22px]" strokeWidth={2} />
                </Link>
              </>
            )}
          </div>
        </div>
        <div className="mt-3">
          <SearchField value={query} onChange={setQuery} />
        </div>
        <div className="mt-3 flex items-center justify-between gap-2">
          <SegmentedControl
            label="Conversation filter"
            value={filter}
            onChange={setFilter}
            options={[
              { value: "all", label: "All" },
              { value: "unread", label: "Unread", count: unreadCount },
            ]}
          />
          <span data-testid="connection-status" role="status" className="flex h-6 items-center text-[13px] font-medium text-muted">
            {!online ? (
              <span className="flex items-center gap-1.5 rounded-full bg-surface2 px-2.5 py-1">
                <CloudOff className="h-3.5 w-3.5" aria-hidden />
                Offline
              </span>
            ) : (
              ""
            )}
          </span>
        </div>
      </header>

      <div className="mt-1">
        {setupBanner}
        <InstallBanner />
      </div>

      {error ? (
        <button type="button" onClick={() => void refresh()} className="px-5 py-2 text-left text-[14px] text-danger">
          {error} Tap to retry.
        </button>
      ) : null}

      <div className="smooth-scroll flex-1 overflow-y-auto pb-[calc(var(--sab)+12px)]">
        {visible.length === 0 ? (
          <EmptyState
            businessSlug={businessSlug}
            searching={query.trim().length > 0 || filter === "unread"}
            allowNewOutbound={allowNewOutbound}
          />
        ) : (
          <ul className="space-y-0.5 px-2 py-1">
            {visible.map((item) => (
              <ConversationRow
                key={item.id}
                businessSlug={businessSlug}
                item={item}
                fresh={freshIds.has(item.id)}
                selecting={editing}
                selected={selectedIds.has(item.id)}
                active={item.id === activeConversationId}
                onToggle={toggleSelect}
              />
            ))}
          </ul>
        )}
        {nextCursor ? (
          <button type="button" onClick={() => void loadMore()} disabled={loadingMore}
            className="ios-press w-full px-5 py-4 text-brand disabled:opacity-50">
            {loadingMore ? "Loading…" : "Load more conversations"}
          </button>
        ) : null}
      </div>

      {editing && canDelete ? (
        <div className="px-4 pb-[calc(var(--sab)+12px)] pt-2">
          <button
            type="button"
            onClick={() => setConfirmDelete(true)}
            disabled={selectedIds.size === 0 || deleting}
            aria-label="Delete selected conversations"
            className="ios-press flex h-[50px] w-full items-center justify-center gap-2 rounded-2xl bg-danger text-[17px] font-semibold text-white disabled:opacity-50"
          >
            <Trash2 className="h-[18px] w-[18px]" aria-hidden />
            {selectedIds.size === 0
              ? "Delete"
              : `Delete ${selectedIds.size} conversation${selectedIds.size === 1 ? "" : "s"}`}
          </button>
        </div>
      ) : null}

      <BottomSheet open={confirmDelete} onClose={() => setConfirmDelete(false)} label="Delete conversations">
        <p className="text-center text-[17px] font-semibold">
          Delete {selectedIds.size} conversation{selectedIds.size === 1 ? "" : "s"}?
        </p>
        <p className="mt-1.5 text-center text-[15px] leading-snug text-muted">
          Every message in them is removed for both operators. This cannot be undone.
        </p>
        <div className="mt-4 flex gap-2 pb-2">
          <button
            type="button"
            onClick={() => setConfirmDelete(false)}
            className="ios-press h-[50px] flex-1 rounded-2xl bg-surface2 text-[17px] font-semibold"
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={() => void deleteSelectedConfirmed()}
            disabled={deleting}
            className="ios-press h-[50px] flex-1 rounded-2xl bg-danger text-[17px] font-semibold text-white disabled:opacity-60"
          >
            {deleting ? "Deleting…" : "Delete"}
          </button>
        </div>
      </BottomSheet>
      <Dialer
        key={dialerKey}
        open={dialerOpen}
        onClose={() => {
          if (!dialing) {
            setDialerOpen(false);
            setDialError(null);
          }
        }}
        onCall={(input) => void dial(input)}
        calling={dialing}
        error={dialError}
      />
      <CallModePicker
        open={modePickerOpen}
        onClose={() => setModePickerOpen(false)}
        onPick={pickDialMode}
        businessName={businessName}
        callerIdDisplay={callerIdDisplay}
      />
      {activeCallMode === "cellular" && pendingDial ? (
        <ActiveCall
          displayName={pendingDial.displayName}
          phoneDisplay={formatPhoneDisplay(pendingDial.e164)}
          phone={pendingDial.e164}
          businessName={businessName}
          callerIdDisplay={callerIdDisplay}
          call={cellular.state}
          mode="cellular"
          onToggleMute={() => {}}
          onToggleSpeaker={() => {}}
          onSendDigits={() => {}}
          onEnd={() => cellular.end()}
          onDismiss={() => {
            cellular.reset();
            setPendingDial(null);
          }}
        />
      ) : activeCallMode === "browser" && pendingDial ? (
        <ActiveCall
          displayName={pendingDial.displayName}
          phoneDisplay={formatPhoneDisplay(pendingDial.e164)}
          phone={pendingDial.e164}
          businessName={businessName}
          callerIdDisplay={callerIdDisplay}
          call={voice.state}
          mode="browser"
          onToggleMute={() => voice.toggleMute()}
          onToggleSpeaker={() => void voice.toggleSpeaker()}
          onSendDigits={(digits) => voice.sendDigits(digits)}
          onEnd={() => voice.end()}
          onDismiss={() => {
            voice.reset();
            setPendingDial(null);
          }}
        />
      ) : null}
      <ToastPill message={toast} />
    </div>
  );
}

const ConversationRow = memo(function ConversationRow({
  businessSlug,
  item,
  fresh,
  selecting,
  selected,
  active,
  onToggle,
}: {
  businessSlug: string;
  item: InboxItem;
  fresh: boolean;
  selecting?: boolean;
  selected?: boolean;
  active?: boolean;
  onToggle?: (id: string) => void;
}) {
  const unread = item.unreadCount > 0;
  const title = item.displayName || formatPhoneDisplay(item.phone);
  const content = (
    <>
      {selecting ? (
        <span
          aria-hidden
          className={`flex h-6 w-6 shrink-0 items-center justify-center rounded-full border-2 ${
            selected ? "border-brand bg-brand" : "border-hairline bg-surface2"
          }`}
        >
          {selected ? <Check className="h-4 w-4 text-white" strokeWidth={3} /> : null}
        </span>
      ) : null}
      <Avatar seed={item.phone} name={item.displayName} size={44} label={`Avatar for ${title}`} />
      <div className="min-w-0 flex-1">
        <div className="flex items-baseline justify-between gap-3">
          <p className={`truncate text-[16px] leading-snug ${unread ? "font-semibold" : "font-medium"}`}>{title}</p>
          <time className={`shrink-0 text-[12.5px] ${unread ? "font-medium text-brand" : "text-faint"}`} suppressHydrationWarning>
            {item.lastMessageAt ? formatInboxTime(new Date(item.lastMessageAt)) : ""}
          </time>
        </div>
        <div className="mt-0.5 flex items-center gap-2">
          <p className={`min-w-0 flex-1 truncate text-[14.5px] leading-snug ${unread ? "font-medium text-ink" : "text-muted"}`}>
            {item.lastDirection === "outbound" ? "You: " : ""}
            {item.preview || " "}
          </p>
          <span
            className={`h-2 w-2 shrink-0 rounded-full ${unread ? "bg-brand" : "bg-transparent"}`}
            aria-hidden={!unread}
            aria-label={unread ? "Unread" : undefined}
          />
        </div>
      </div>
    </>
  );

  const rowClass = `flex w-full items-center gap-3 rounded-[14px] px-2.5 py-2.5 text-left transition-colors duration-100 ${
    active ? "bg-brand-soft" : "hover:bg-[var(--row-hover)] active:bg-[var(--row-pressed)]"
  }`;

  return (
    <li className={fresh ? "row-enter" : ""}>
      {selecting ? (
        <button
          type="button"
          onClick={() => onToggle?.(item.id)}
          aria-pressed={Boolean(selected)}
          aria-label={`Select conversation with ${title}`}
          data-testid={`conversation-${item.id}`}
          className={rowClass}
        >
          {content}
        </button>
      ) : (
        <Link
          href={workspacePath(businessSlug, `/c/${item.id}`)}
          data-testid={`conversation-${item.id}`}
          className={rowClass}
        >
          {content}
        </Link>
      )}
    </li>
  );
});

function EmptyState({
  businessSlug,
  searching,
  allowNewOutbound,
}: {
  businessSlug: string;
  searching: boolean;
  allowNewOutbound: boolean;
}) {
  if (searching) {
    return (
      <div className="px-8 py-16 text-center">
        <p className="text-[17px] font-semibold">No results</p>
        <p className="mt-1.5 text-[15px] text-muted">Try a different name or number.</p>
      </div>
    );
  }
  return (
    <div className="flex flex-col items-center px-8 py-16 text-center">
      <div className="flex h-[72px] w-[72px] items-center justify-center rounded-full bg-brand-soft text-brand" aria-hidden>
        <MessageSquare className="h-8 w-8" />
      </div>
      <p className="mt-5 text-[19px] font-semibold">No messages yet</p>
      <p className="mt-1.5 max-w-[260px] text-[15px] leading-snug text-muted">New customer texts will show up here.</p>
      {allowNewOutbound ? (
        <Link
          href={workspacePath(businessSlug, "/new")}
          className="ios-press mt-6 inline-flex h-12 items-center justify-center rounded-2xl bg-brand px-6 text-[17px] font-semibold text-white"
        >
          New message
        </Link>
      ) : null}
    </div>
  );
}
