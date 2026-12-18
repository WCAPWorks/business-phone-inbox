import { beforeEach, afterEach, describe, expect, it, vi } from "vitest";
const key = Buffer.alloc(65, 1).toString("base64url");
let permission: NotificationPermission;
let subscription: { endpoint: string; expirationTime: number | null; options: object; toJSON: () => object; unsubscribe: ReturnType<typeof vi.fn> } | null;
let register: ReturnType<typeof vi.fn>, subscribe: ReturnType<typeof vi.fn>, requestPermission: ReturnType<typeof vi.fn>, fetcher: ReturnType<typeof vi.fn>;
let cache: Map<string, Response>;
function makeSub() { return { endpoint: "https://web.push.apple.com/synthetic", expirationTime: null, options: {}, toJSON: () => ({ endpoint: "https://web.push.apple.com/synthetic", keys: { p256dh: key, auth: "synthetic" } }), unsubscribe: vi.fn(async () => true) }; }

beforeEach(() => {
  vi.resetModules(); permission = "granted"; subscription = makeSub(); cache = new Map();
  subscribe = vi.fn(async () => { subscription = makeSub(); return subscription; });
  requestPermission = vi.fn(async () => { permission = "granted"; return permission; });
  const registration = { pushManager: { getSubscription: vi.fn(async () => subscription), subscribe }, getNotifications: vi.fn(async () => []) };
  register = vi.fn(async () => registration);
  vi.stubGlobal("window", { Notification: {}, PushManager: {}, caches: {} });
  vi.stubGlobal("Notification", { get permission() { return permission; }, requestPermission });
  vi.stubGlobal("navigator", { serviceWorker: { register, ready: Promise.resolve(registration), getRegistration: vi.fn(async () => registration) }, setAppBadge: vi.fn(async () => {}), clearAppBadge: vi.fn(async () => {}) });
  vi.stubGlobal("caches", { open: vi.fn(async () => ({ put: async (k: string, v: Response) => { cache.set(k, v); }, match: async (k: string) => cache.get(k)?.clone(), delete: async (k: string) => cache.delete(k) })), delete: vi.fn(async () => { cache.clear(); return true; }) });
  fetcher = vi.fn(async (_path: string, init?: RequestInit) => new Response(JSON.stringify(init?.method === "POST" ? { recipient: "current-account", unreadCount: 2 } : { configured: true, publicKey: key, unreadCount: 2 })));
  vi.stubGlobal("fetch", fetcher);
});
afterEach(() => vi.unstubAllGlobals());

describe("device registration health and healing", () => {
  it("reconciles existing permission and device without requesting permission", async () => {
    const { reconcilePush, pushHealth } = await import("@/lib/client/push");
    expect(await reconcilePush()).toBe("operational"); expect(pushHealth.getSnapshot()).toBe("operational");
    expect(requestPermission).not.toHaveBeenCalled(); expect(subscribe).not.toHaveBeenCalled();
    expect(fetcher).toHaveBeenCalledWith("/api/push/subscribe", expect.objectContaining({ method: "POST" }));
    expect(await cache.get("/__obp_push_owner")?.text()).toBe("current-account");
  });
  it("does not report operational from OS permission when the server fails", async () => {
    fetcher.mockResolvedValueOnce(new Response(JSON.stringify({ configured: true, publicKey: key, unreadCount: 0 })))
      .mockResolvedValueOnce(new Response(JSON.stringify({ error: "unavailable" }), { status: 503 }));
    const { reconcilePush } = await import("@/lib/client/push"); expect(await reconcilePush()).toBe("problem");
    expect(cache.size).toBe(0);
  });
  it("recovers a missing subscription without prompting", async () => {
    subscription = null; const { reconcilePush } = await import("@/lib/client/push");
    expect(await reconcilePush()).toBe("operational"); expect(subscribe).toHaveBeenCalledTimes(1); expect(requestPermission).not.toHaveBeenCalled();
  });
  it("exposes a repair action when iOS requires a gesture to recreate a subscription", async () => {
    subscription = null; subscribe.mockRejectedValueOnce(new Error("gesture required"));
    const { reconcilePush, enablePush } = await import("@/lib/client/push");
    expect(await reconcilePush()).toBe("missing"); expect(await enablePush()).toBe("operational"); expect(requestPermission).not.toHaveBeenCalled();
  });
  it("does not prompt for denied permission; heals after permission is restored", async () => {
    permission = "denied"; const { reconcilePush } = await import("@/lib/client/push");
    expect(await reconcilePush()).toBe("denied"); expect(fetcher).not.toHaveBeenCalled();
    permission = "granted"; expect(await reconcilePush()).toBe("operational"); expect(requestPermission).not.toHaveBeenCalled();
  });
  it("prompts only on the explicit enable gesture and only for default permission", async () => {
    permission = "default"; const { reconcilePush, enablePush } = await import("@/lib/client/push");
    expect(await reconcilePush()).toBe("off"); expect(requestPermission).not.toHaveBeenCalled();
    expect(await enablePush()).toBe("operational"); await enablePush(); expect(requestPermission).toHaveBeenCalledTimes(1);
  });
  it("handles unsupported browsers and missing configuration", async () => {
    const { reconcilePush } = await import("@/lib/client/push");
    vi.stubGlobal("window", {}); expect(await reconcilePush()).toBe("unsupported");
    vi.stubGlobal("window", { Notification: {}, PushManager: {} });
    fetcher.mockResolvedValue(new Response(JSON.stringify({ configured: false, publicKey: null, unreadCount: 0 })));
    expect(await reconcilePush()).toBe("configuration");
  });
  it("serializes repeated reconciliation and refreshes registration on account changes", async () => {
    const { reconcilePush, clearPreviousPushAccount } = await import("@/lib/client/push");
    await Promise.all([reconcilePush(), reconcilePush(), reconcilePush()]);
    expect(fetcher).toHaveBeenCalledTimes(2);
    await clearPreviousPushAccount("next-account"); expect(cache.size).toBe(0);
    fetcher.mockImplementation(async (_path: string, init?: RequestInit) => new Response(JSON.stringify(init?.method === "POST" ? { recipient: "next-account", unreadCount: 0 } : { configured: true, publicKey: key, unreadCount: 0 })));
    await reconcilePush(); expect(await cache.get("/__obp_push_owner")?.text()).toBe("next-account");
  });
  it("unsubscribes only on logout and suspends subsequent automatic registration", async () => {
    const { reconcilePush, preparePushLogout } = await import("@/lib/client/push");
    await reconcilePush(); const current = subscription!; await preparePushLogout();
    expect(cache.size).toBe(0); expect(current.unsubscribe).toHaveBeenCalledTimes(1);
    const requests = fetcher.mock.calls.length; await reconcilePush(); expect(fetcher).toHaveBeenCalledTimes(requests);
  });
  it("replaces expired subscriptions and clears zero badges", async () => {
    const current = subscription!; current.expirationTime = 1;
    const { reconcilePush, applyGlobalBadge } = await import("@/lib/client/push");
    await reconcilePush(); expect(current.unsubscribe).toHaveBeenCalledTimes(1); expect(subscribe).toHaveBeenCalledTimes(1);
    await applyGlobalBadge(0); expect(navigator.clearAppBadge).toHaveBeenCalled();
  });
});
