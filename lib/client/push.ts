import { api, ApiError } from "@/lib/client/api";

export type PushHealth = "checking" | "operational" | "missing" | "denied" | "unsupported" | "configuration" | "problem" | "delivery" | "off";
export const PUSH_STATE_CACHE = "obp-push-state-v1";
const OWNER_KEY = "/__obp_push_owner";
let health: PushHealth = "checking";
const listeners = new Set<() => void>();
let running: Promise<PushHealth> | null = null;
let suspended = false;
let account: string | undefined;
let generation = 0;
let runningGeneration = 0;
export const pushHealth = {
  subscribe(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener); }; },
  getSnapshot: () => health,
  getServerSnapshot: (): PushHealth => "checking",
};
function setHealth(value: PushHealth) { health = value; for (const listener of listeners) listener(); return value; }
export async function applyGlobalBadge(count: number) {
  const nav = navigator as Navigator & { setAppBadge?: (n: number) => Promise<void>; clearAppBadge?: () => Promise<void> };
  try { if (count > 0) await nav.setAppBadge?.(count); else await nav.clearAppBadge?.(); } catch { /* badges are optional */ }
}
function keyBytes(value: string) {
  return Uint8Array.from(atob(value.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));
}
async function ready() {
  let timer: ReturnType<typeof setTimeout>;
  try {
    await navigator.serviceWorker.register("/sw.js", { scope: "/", updateViaCache: "none" });
    return await Promise.race([navigator.serviceWorker.ready,
      new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error("worker unavailable")), 8000); })]);
  } finally { clearTimeout(timer!); }
}

// No selected workspace appears in this protocol. Only an explicit button may prompt.
export function reconcilePush(): Promise<PushHealth> {
  if (suspended) return Promise.resolve(health);
  if (running) return runningGeneration === generation ? running : running.then(() => reconcilePush());
  const startedGeneration = generation;
  runningGeneration = generation;
  running = (async () => {
    if (!("Notification" in window) || !("serviceWorker" in navigator) || !("PushManager" in window)) return setHealth("unsupported");
    if (Notification.permission !== "granted") return setHealth(Notification.permission === "denied" ? "denied" : "off");
    try {
      const config = await api<{ configured: boolean; publicKey: string | null; unreadCount: number; resetSubscription?: boolean }>("/api/push/subscribe", { signal: AbortSignal.timeout(10_000) });
      await applyGlobalBadge(config.unreadCount);
      if (!config.configured || !config.publicKey) return setHealth("configuration");
      const registration = await ready();
      let sub = await registration.pushManager.getSubscription();
      if (sub && (config.resetSubscription || sub.expirationTime && sub.expirationTime <= Date.now() ||
          sub.options.applicationServerKey && Array.from(new Uint8Array(sub.options.applicationServerKey)).join() !== Array.from(keyBytes(config.publicKey)).join())) {
        await api("/api/push/unsubscribe", { method: "POST", body: JSON.stringify({ endpoint: sub.endpoint }) });
        await sub.unsubscribe(); sub = null;
      }
      if (!sub) {
        setHealth("missing");
        try { sub = await registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: keyBytes(config.publicKey) }); }
        catch { return setHealth("missing"); }
      }
      const result = await api<{ recipient: string; unreadCount: number; deliveryProblem?: boolean }>("/api/push/subscribe", { method: "POST", body: JSON.stringify(sub.toJSON()), signal: AbortSignal.timeout(10_000) });
      if (suspended || startedGeneration !== generation) return health;
      if (account && result.recipient !== account) return setHealth("problem");
      // The worker checks this binding even when no window is open. Queued pushes
      // for a previous account cannot display after this device is rebound.
      const cache = await caches.open(PUSH_STATE_CACHE);
      await cache.put(OWNER_KEY, new Response(result.recipient));
      await applyGlobalBadge(result.unreadCount);
      return setHealth(result.deliveryProblem ? "delivery" : "operational");
    } catch (error) {
      return setHealth(error instanceof ApiError && error.code === "PUSH_CONFIGURATION" ? "configuration" : "problem");
    }
  })().finally(() => { running = null; });
  return running;
}

export async function enablePush() {
  if (!("Notification" in window)) return setHealth("unsupported");
  // Must be invoked directly from a user gesture, before any asynchronous I/O.
  if (Notification.permission === "default") await Notification.requestPermission();
  return reconcilePush();
}

export function clearLocalComposerDrafts() {
  // Drafts are per-tab session storage; without this the next operator on
  // a shared device inherits the previous operator's unsent text.
  try {
    for (let i = sessionStorage.length - 1; i >= 0; i -= 1) {
      const key = sessionStorage.key(i);
      if (key?.startsWith("obp-draft-")) sessionStorage.removeItem(key);
    }
  } catch {
    // Storage unavailable (private mode): nothing to clear.
  }
}

export async function preparePushLogout() {
  clearLocalComposerDrafts();
  suspended = true;
  await running;
  await caches.delete(PUSH_STATE_CACHE);
  await applyGlobalBadge(0);
  const registration = await navigator.serviceWorker?.getRegistration("/");
  const sub = await registration?.pushManager?.getSubscription();
  if (sub) {
    await api("/api/push/unsubscribe", { method: "POST", body: JSON.stringify({ endpoint: sub.endpoint }) });
    await sub.unsubscribe();
  }
}

export function resumePush() { suspended = false; }

export async function clearPreviousPushAccount(recipient: string) {
  if (account !== recipient) { account = recipient; generation++; }
  if (!("caches" in window)) return;
  const cache = await caches.open(PUSH_STATE_CACHE);
  const previous = await cache.match(OWNER_KEY);
  if (previous && await previous.text() !== recipient) {
    await cache.delete(OWNER_KEY);
    const registration = await navigator.serviceWorker?.getRegistration("/");
    const notifications = await registration?.getNotifications();
    notifications?.forEach((notification) => notification.close());
    await applyGlobalBadge(0);
  }
}

export async function clearPushDisplay() {
  suspended = true;
  generation++;
  if ("caches" in window) await caches.delete(PUSH_STATE_CACHE);
  const registration = await navigator.serviceWorker?.getRegistration("/");
  const notifications = await registration?.getNotifications();
  notifications?.forEach((notification) => notification.close());
  await applyGlobalBadge(0);
}
