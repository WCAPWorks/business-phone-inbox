/* Business Phone Inbox service worker.
 * Caches only the static app shell. Never caches /api, HTML, or message data.
 */
const SHELL = "obp-shell-v5";
const PRECACHE = [
  "/icons/icon-192.png",
  "/icons/icon-512.png",
  "/icons/badge-96.png",
  "/apple-touch-icon.png",
  "/favicon.png",
  "/favicon.svg",
  "/favicon.ico",
];

// Updates wait until the user accepts them (the page posts
// { type: "obp:skipWaiting" }), so a new version never reloads the app
// mid-call or mid-composition. The page offers the update instead.
self.addEventListener("install", (event) => {
  event.waitUntil(caches.open(SHELL).then((cache) => cache.addAll(PRECACHE)));
});

self.addEventListener("message", (event) => {
  if (event.data && event.data.type === "obp:skipWaiting") {
    self.skipWaiting();
  }
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(
        keys.map((key) => {
          if (key !== SHELL && key !== "obp-push-state-v1") return caches.delete(key);
          return undefined;
        }),
      ),
    ).then(() => self.clients.claim()),
  );
});

self.addEventListener("fetch", (event) => {
  const { request } = event;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  if (url.pathname.startsWith("/api/")) return;
  if (request.method !== "GET") return;
  if (request.headers.has("authorization")) return;
  if (request.mode === "navigate" || (request.headers.get("accept") || "").includes("text/html")) {
    return;
  }
  const isStatic =
    url.pathname.startsWith("/_next/static/") ||
    url.pathname.startsWith("/icons/") ||
    PRECACHE.includes(url.pathname);
  if (!isStatic) return;
  event.respondWith(
    caches.match(request).then((cached) => {
      if (cached) return cached;
      return fetch(request).then((response) => {
        const cacheControl = response.headers.get("cache-control") || "";
        if (
          response.ok &&
          response.type === "basic" &&
          !response.headers.has("set-cookie") &&
          !/\b(no-store|private)\b/i.test(cacheControl)
        ) {
          const copy = response.clone();
          caches.open(SHELL).then((cache) => cache.put(request, copy));
        }
        return response;
      });
    }),
  );
});

self.addEventListener("push", (event) => {
  let payload = { title: "Business Phone Inbox", body: "New message", url: "/", unreadCount: 0 };
  try {
    if (event.data) payload = { ...payload, ...event.data.json() };
  } catch {
    payload.body = "New message";
  }
  event.waitUntil(
    (async () => {
      // Require the current device-account binding. No cookies, session tokens,
      // customer data or subscription secrets are stored in this marker.
      const owner = await (await caches.open("obp-push-state-v1")).match("/__obp_push_owner");
      if (!owner || !payload.recipient || await owner.text() !== payload.recipient) return;
      if (navigator.setAppBadge && Number.isSafeInteger(payload.unreadCount) && payload.unreadCount >= 0) {
        try {
          await navigator.setAppBadge(payload.unreadCount);
        } catch {
          /* unsupported */
        }
      }
      const safeUrl = safeNotificationUrl(payload.url);
      const safeConversationId =
        typeof payload.conversationId === "string" &&
        /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(payload.conversationId)
          ? payload.conversationId
          : null;
      await self.registration.showNotification(payload.title || "Business Phone Inbox", {
        body: payload.body,
        icon: "/icons/icon-192.png",
        badge: "/icons/badge-96.png",
        tag: payload.tag || undefined,
        data: { url: safeUrl },
      });
      // Cross-device sync: wake any open inbox/thread so new arrivals render
      // immediately instead of waiting for the next poll.
      try {
        const clients = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
        for (const client of clients) {
          try {
            if (new URL(client.url).origin !== self.location.origin) continue;
          } catch {
            continue;
          }
          client.postMessage({
            type: "obp:push",
            kind: payload.kind || "inbound",
            conversationId: safeConversationId,
            url: safeUrl,
          });
        }
      } catch {
        /* messaging the page is best-effort */
      }
    })(),
  );
});

function safeNotificationUrl(value) {
  try {
    const url = new URL(value || "/", self.location.origin);
    return url.origin === self.location.origin && /^\/w\/[a-z0-9-]+\/(?:c\/[0-9a-f-]+|voicemails)$/i.test(url.pathname)
      ? url.pathname : "/";
  } catch { return "/"; }
}

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const url = safeNotificationUrl(event.notification.data?.url);
  event.waitUntil((async () => {
    const clients = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
    for (const client of clients) {
      if (new URL(client.url).origin !== self.location.origin || !("navigate" in client)) continue;
      const navigated = await client.navigate(url);
      if (navigated) { await navigated.focus(); return; }
    }
    if (self.clients.openWindow) await self.clients.openWindow(url);
  })());
});
