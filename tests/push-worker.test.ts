import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { describe, expect, it, vi } from "vitest";

function worker(owner = "account-a", clients: object[] = []) {
  const handlers = new Map<string, (event: object) => void>();
  const showNotification = vi.fn(async () => {}), setAppBadge = vi.fn(async () => {}), openWindow = vi.fn(async () => {});
  runInNewContext(readFileSync("public/sw.js", "utf8"), {
    URL, navigator: { setAppBadge },
    caches: { open: async () => ({ match: async () => owner ? { text: async () => owner } : undefined }) },
    self: { location: { origin: "https://messages.test" }, addEventListener: (name: string, cb: (event: object) => void) => handlers.set(name, cb),
      registration: { showNotification }, clients: { matchAll: async () => clients, openWindow } },
  });
  async function push(payload: object) {
    let work: Promise<void> | undefined;
    handlers.get("push")!({ data: { json: () => payload }, waitUntil: (promise: Promise<void>) => { work = promise; } });
    await work;
  }
  async function click(url: string) {
    let work: Promise<void> | undefined;
    handlers.get("notificationclick")!({ notification: { close: vi.fn(), data: { url } }, waitUntil: (promise: Promise<void>) => { work = promise; } });
    await work;
  }
  return { push, click, showNotification, setAppBadge, openWindow };
}
const payload = { title: "Demo Works, New Message", body: "New message from Sam", url: "/w/works/c/123", recipient: "account-a", unreadCount: 5, tag: "message:123" };
describe("background and closed PWA worker", () => {
  it("shows a business notification with no open clients and applies a global badge", async () => {
    const w = worker(); await w.push(payload);
    expect(w.showNotification).toHaveBeenCalledWith(payload.title, expect.objectContaining({ body: payload.body, data: { url: payload.url }, tag: payload.tag }));
    expect(w.setAppBadge).toHaveBeenCalledWith(5);
  });
  it("also shows notifications when a window is open and signals refresh", async () => {
    const postMessage = vi.fn(); const w = worker("account-a", [{ url: "https://messages.test/w/works/inbox", postMessage }]); await w.push(payload);
    expect(w.showNotification).toHaveBeenCalledTimes(1); expect(postMessage).toHaveBeenCalledWith(expect.objectContaining({ type: "obp:push", url: payload.url }));
  });
  it.each(["account-b", ""])("suppresses queued pushes after account switch or logout (%s)", async (owner) => {
    const w = worker(owner); await w.push(payload); expect(w.showNotification).not.toHaveBeenCalled(); expect(w.setAppBadge).not.toHaveBeenCalled();
  });
  it("clears a stale badge when global unread reaches zero", async () => {
    const w = worker(); await w.push({ ...payload, unreadCount: 0 }); expect(w.setAppBadge).toHaveBeenCalledWith(0);
  });
  it("opens the exact workspace and thread when the PWA is closed", async () => {
    const w = worker(); await w.click(payload.url); expect(w.openWindow).toHaveBeenCalledWith(payload.url);
  });
  it("awaits navigation before focusing an existing window", async () => {
    const focus = vi.fn(async () => {}), navigate = vi.fn(async () => ({ focus }));
    const w = worker("account-a", [{ url: "https://messages.test/w/detailing/inbox", navigate }]);
    await w.click(payload.url); expect(navigate).toHaveBeenCalledWith(payload.url); expect(focus).toHaveBeenCalledTimes(1); expect(w.openWindow).not.toHaveBeenCalled();
  });
  it("never opens a cross-origin or malformed URL from a notification", async () => {
    const w = worker(); await w.click("https://unrelated.test/private"); expect(w.openWindow).toHaveBeenCalledWith("/");
  });
});
