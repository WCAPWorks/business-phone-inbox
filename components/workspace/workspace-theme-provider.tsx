"use client";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
} from "react";
import { DEFAULT_ACCENT_COLOR, validateAccentColor } from "@/lib/branding";
import { POLL_INTERVAL_MS } from "@/lib/constants";
import { useVisibilityPoll } from "@/hooks/use-visibility-poll";
import { api } from "@/lib/client/api";

type WorkspaceThemeContextValue = {
  businessId: string;
  persistedAccent: string;
  effectiveAccent: string;
  setPreviewAccent: (hex: string | null) => void;
  clearPreview: () => void;
  commitAccent: (hex: string, updatedAt?: string | null) => void;
};

type ThemeBroadcastMessage = {
  businessId: string;
  accentColor: string;
  updatedAt: string | null;
};

const CHANNEL_NAME = "obp-workspace-theme";
const WorkspaceThemeContext = createContext<WorkspaceThemeContextValue | null>(null);

const useIsomorphicLayoutEffect = typeof window !== "undefined" ? useLayoutEffect : useEffect;

function normalizeOrFallback(raw: string | null | undefined): string {
  return validateAccentColor(raw) ?? DEFAULT_ACCENT_COLOR;
}

function parseTimestamp(iso: string | null | undefined): number {
  if (!iso) return 0;
  const ms = Date.parse(iso);
  return Number.isFinite(ms) ? ms : 0;
}

/**
 * Single source of truth for the active workspace accent colour.
 *
 * - Renders `--brand-accent` directly on `[data-workspace-shell]` during SSR
 *   so first paint already carries the saved colour with zero flash.
 * - Syncs `--brand-accent` to `document.documentElement` so overlays, focus
 *   rings, and selection highlights stay aligned.
 * - Isolates workspaces cleanly when `businessId` changes.
 * - Separates temporary unsaved previews from persisted server state so
 *   unmounting the picker or cancelling never reverts a saved colour.
 * - Broadcasts commits across open tabs via BroadcastChannel and reconciles
 *   remote changes via visibility-aware session polling, ignoring stale timestamps.
 */
export function WorkspaceThemeProvider({
  businessId,
  businessSlug,
  initialAccent,
  initialUpdatedAt = null,
  children,
}: {
  businessId: string;
  businessSlug: string;
  initialAccent: string;
  initialUpdatedAt?: string | null;
  children: ReactNode;
}) {
  const safeInitial = normalizeOrFallback(initialAccent);
  const [state, setState] = useState<{
    businessId: string;
    persistedAccent: string;
    persistedUpdatedAt: string | null;
    previewAccent: string | null;
  }>({
    businessId,
    persistedAccent: safeInitial,
    persistedUpdatedAt: initialUpdatedAt,
    previewAccent: null,
  });

  const lastCommittedTsRef = useRef<number>(parseTimestamp(initialUpdatedAt));
  const activeBusinessIdRef = useRef(businessId);
  const prevBusinessIdRef = useRef(businessId);
  const hasPreviewRef = useRef(false);
  const channelRef = useRef<BroadcastChannel | null>(null);

  // Immediately isolate when switching workspaces or receiving newer SSR props.
  if (state.businessId !== businessId) {
    setState({
      businessId,
      persistedAccent: safeInitial,
      persistedUpdatedAt: initialUpdatedAt,
      previewAccent: null,
    });
  } else {
    const incomingTs = parseTimestamp(initialUpdatedAt);
    const currentTs = parseTimestamp(state.persistedUpdatedAt);
    if (
      initialUpdatedAt &&
      incomingTs > currentTs &&
      safeInitial !== state.persistedAccent
    ) {
      setState((prev) => ({
        ...prev,
        persistedAccent: safeInitial,
        persistedUpdatedAt: initialUpdatedAt,
      }));
    }
  }

  useEffect(() => {
    activeBusinessIdRef.current = businessId;
    if (prevBusinessIdRef.current !== businessId) {
      prevBusinessIdRef.current = businessId;
      lastCommittedTsRef.current = parseTimestamp(initialUpdatedAt);
    } else {
      lastCommittedTsRef.current = Math.max(
        lastCommittedTsRef.current,
        parseTimestamp(initialUpdatedAt),
      );
    }
  }, [businessId, initialUpdatedAt]);

  useEffect(() => {
    hasPreviewRef.current = state.previewAccent !== null;
  }, [state.previewAccent]);

  const effectiveAccent = state.previewAccent ?? state.persistedAccent;

  // Apply to document root so ::selection, :focus-visible, and portalled UI match.
  useIsomorphicLayoutEffect(() => {
    const root = document.documentElement;
    root.style.setProperty("--brand-accent", effectiveAccent);
    root.dataset.workspaceAccent = effectiveAccent;
    root.dataset.workspaceOwner = businessId;
  }, [effectiveAccent, businessId]);

  // Clean up root variable only if this workspace still owns it (prevents outgoing layout unmount
  // from stripping the incoming workspace's accent colour during workspace switching).
  useEffect(() => {
    return () => {
      const root = document.documentElement;
      if (root.dataset.workspaceOwner === businessId) {
        root.style.removeProperty("--brand-accent");
        delete root.dataset.workspaceAccent;
        delete root.dataset.workspaceOwner;
      }
    };
  }, [businessId]);

  const applyRemoteAccent = useCallback(
    (targetBusinessId: string, accentColor: string, updatedAt: string | null) => {
      if (targetBusinessId !== activeBusinessIdRef.current) return;
      const valid = validateAccentColor(accentColor);
      if (!valid) return;
      const incomingTs = parseTimestamp(updatedAt);
      if (incomingTs > 0 && incomingTs <= lastCommittedTsRef.current) return;
      if (incomingTs > 0) lastCommittedTsRef.current = incomingTs;
      setState((prev) => {
        if (prev.businessId !== targetBusinessId) return prev;
        if (prev.persistedAccent === valid && prev.persistedUpdatedAt === updatedAt) return prev;
        return {
          ...prev,
          persistedAccent: valid,
          persistedUpdatedAt: updatedAt ?? prev.persistedUpdatedAt,
        };
      });
    },
    [],
  );

  // Instant cross-tab sync within the same browser.
  useEffect(() => {
    if (typeof BroadcastChannel === "undefined") return;
    const channel = new BroadcastChannel(CHANNEL_NAME);
    channelRef.current = channel;
    channel.onmessage = (event: MessageEvent<ThemeBroadcastMessage>) => {
      const data = event.data;
      if (!data || typeof data !== "object") return;
      applyRemoteAccent(data.businessId, data.accentColor, data.updatedAt ?? null);
    };
    return () => {
      channel.close();
      if (channelRef.current === channel) channelRef.current = null;
    };
  }, [applyRemoteAccent]);

  // Cross-session sync using the existing visibility-aware polling interval.
  // Never fires immediately after SSR and never overwrites an active preview.
  useVisibilityPoll(
    useCallback(async () => {
      if (hasPreviewRef.current) return;
      const reqBusinessId = activeBusinessIdRef.current;
      try {
        const res = await api<{
          workspaces?: Array<{ id: string; slug: string; accentColor?: string; updatedAt?: string | null }>;
        }>(`/api/session?business=${encodeURIComponent(businessSlug)}`);
        if (reqBusinessId !== activeBusinessIdRef.current || hasPreviewRef.current) return;
        const match = res.workspaces?.find((ws) => ws.id === reqBusinessId);
        if (match?.accentColor) {
          applyRemoteAccent(match.id, match.accentColor, match.updatedAt ?? null);
        }
      } catch {
        // Silent: next poll retries; never flash or revert the active colour.
      }
    }, [businessSlug, applyRemoteAccent]),
    POLL_INTERVAL_MS,
    { immediate: false },
  );

  const setPreviewAccent = useCallback((hex: string | null) => {
    if (hex === null) {
      setState((prev) => (prev.previewAccent === null ? prev : { ...prev, previewAccent: null }));
      return;
    }
    const valid = validateAccentColor(hex);
    if (!valid) return;
    setState((prev) => (prev.previewAccent === valid ? prev : { ...prev, previewAccent: valid }));
  }, []);

  const clearPreview = useCallback(() => {
    setState((prev) => (prev.previewAccent === null ? prev : { ...prev, previewAccent: null }));
  }, []);

  const commitAccent = useCallback((hex: string, updatedAt?: string | null) => {
    const valid = normalizeOrFallback(hex);
    const ts = parseTimestamp(updatedAt) || Date.now();
    const iso = updatedAt ?? new Date(ts).toISOString();
    if (ts >= lastCommittedTsRef.current) {
      lastCommittedTsRef.current = ts;
    }
    setState((prev) => ({
      ...prev,
      persistedAccent: valid,
      persistedUpdatedAt: iso,
      previewAccent: null,
    }));
    channelRef.current?.postMessage({
      businessId: activeBusinessIdRef.current,
      accentColor: valid,
      updatedAt: iso,
    } satisfies ThemeBroadcastMessage);
  }, []);

  const value = useMemo<WorkspaceThemeContextValue>(
    () => ({
      businessId: state.businessId,
      persistedAccent: state.persistedAccent,
      effectiveAccent,
      setPreviewAccent,
      clearPreview,
      commitAccent,
    }),
    [state.businessId, state.persistedAccent, effectiveAccent, setPreviewAccent, clearPreview, commitAccent],
  );

  const shellStyle = useMemo(
    () => ({ "--brand-accent": effectiveAccent }) as CSSProperties,
    [effectiveAccent],
  );

  return (
    <WorkspaceThemeContext.Provider value={value}>
      <div
        data-workspace-shell=""
        data-business-id={businessId}
        className="contents"
        style={shellStyle}
      >
        {children}
      </div>
    </WorkspaceThemeContext.Provider>
  );
}

/** Optional hook: returns null outside workspace layout (e.g. /setup). */
export function useWorkspaceTheme(): WorkspaceThemeContextValue | null {
  return useContext(WorkspaceThemeContext);
}
