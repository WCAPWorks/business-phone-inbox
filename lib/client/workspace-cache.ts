"use client";

/**
 * Lightweight, workspace-scoped in-memory cache for fast warm navigation
 * between conversations without ever leaking data across workspaces or writing
 * private message content into persistent/shared browser caches.
 */

type CacheEntry<T> = {
  value: T;
  storedAt: number;
};

const MAX_ENTRIES = 40;
const TTL_MS = 60_000;

const store = new Map<string, CacheEntry<unknown>>();
let activeWorkspaceSlug: string | null = null;

function keyFor(businessSlug: string, key: string): string {
  return `${businessSlug}::${key}`;
}

export function ensureWorkspaceCacheScope(businessSlug: string) {
  if (activeWorkspaceSlug !== null && activeWorkspaceSlug !== businessSlug) {
    store.clear();
  }
  activeWorkspaceSlug = businessSlug;
}

export function clearWorkspaceCache() {
  store.clear();
  activeWorkspaceSlug = null;
}

export function getCachedValue<T>(businessSlug: string, key: string): T | null {
  if (activeWorkspaceSlug !== businessSlug) return null;
  const entry = store.get(keyFor(businessSlug, key));
  if (!entry) return null;
  if (Date.now() - entry.storedAt > TTL_MS) {
    store.delete(keyFor(businessSlug, key));
    return null;
  }
  return entry.value as T;
}

export function setCachedValue<T>(businessSlug: string, key: string, value: T) {
  ensureWorkspaceCacheScope(businessSlug);
  const fullKey = keyFor(businessSlug, key);
  if (store.size >= MAX_ENTRIES && !store.has(fullKey)) {
    const oldest = store.keys().next().value;
    if (oldest) store.delete(oldest);
  }
  store.set(fullKey, { value, storedAt: Date.now() });
}
