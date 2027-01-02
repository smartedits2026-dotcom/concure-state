// State Conquest service worker (v12 cache).
// Versioned cache so an update never serves a stale old version.
// On activate it claims all clients and deletes every older cache.
const CACHE_NAME = "sc-v13";
const ASSETS = [
  "/",
  "/index.html",
  "/icon-192.png",
  "/icon-512.png",
  "/icon-512-maskable.png",
  "/manifest.json",
  "https://cdn.jsdelivr.net/npm/d3-delaunay@6/dist/d3-delaunay.min.js",
  "https://www.gstatic.com/firebasejs/10.12.2/firebase-app-compat.js",
  "https://www.gstatic.com/firebasejs/10.12.2/firebase-database-compat.js",
  "https://www.gstatic.com/firebasejs/10.12.2/firebase-auth-compat.js"
];

// Install: pre-cache core assets. If any fail, still install.
self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => cache.addAll(ASSETS).catch((e) => {
      console.warn("[sw] install cache partial:", e);
    })).then(() => self.skipWaiting())
  );
});

// Activate: take control of all pages immediately and purge old caches.
self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys().then((keys) => Promise.all(
      keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k))
    )).then(() => self.clients.claim())
  );
});

// Allow the page to tell a waiting worker to activate now (instant auto-update).
self.addEventListener("message", (event) => {
  if (event.data && event.data.type === "SKIP_WAITING") self.skipWaiting();
});

// Tapping a notification opens/focuses the app.
self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  event.waitUntil((async () => {
    const clientList = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
    for (const c of clientList) { if ("focus" in c) return c.focus(); }
    if (self.clients.openWindow) return self.clients.openWindow("/");
  })());
});

// Web Push receiver (server-push ready; also shows notifications for push).
self.addEventListener("push", (event) => {
  let data = {};
  try { data = event.data ? event.data.json() : {}; } catch (e) {}
  const title = data.title || "State Conquest";
  const body = data.body || "";
  event.waitUntil(self.registration.showNotification(title, {
    body: body,
    icon: "/icon-192.png",
    badge: "/icon-192.png",
    tag: data.tag || "sc",
    data: { url: data.url || "/" }
  }));
});

// Fetch: network-first for the HTML page (always latest), cache-first for
// static assets, never serve a stale cached HTML after an update.
self.addEventListener("fetch", (event) => {
  const url = new URL(event.request.url);
  const isHtml = event.request.mode === "navigate" || url.pathname.endsWith(".html");

  if (isHtml) {
    // HTML: network first, fall back to cache, never keep a stale page.
    event.respondWith(
      fetch(event.request).then((res) => {
        const clone = res.clone();
        caches.open(CACHE_NAME).then((c) => c.put(event.request, clone)).catch(() => {});
        return res;
      }).catch(() => caches.match(event.request))
    );
    return;
  }

  // Static assets: cache first, then network.
  event.respondWith(
    caches.match(event.request).then((cached) => {
      if (cached) return cached;
      return fetch(event.request).then((res) => {
        if (res.ok) {
          const clone = res.clone();
          caches.open(CACHE_NAME).then((c) => c.put(event.request, clone)).catch(() => {});
        }
        return res;
      });
    })
  );
});
