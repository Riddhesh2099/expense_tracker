// Ridventure service worker: an offline app shell, plus the share target. No libraries.
// Data (Firestore) is NOT cached here: Firestore's own persistent cache handles that, and cross-origin requests
// are left alone entirely.
const SHELL = "ridv-shell-v1";
const SHARE = "ridv-share";

self.addEventListener("install", (event) => {
  event.waitUntil(caches.open(SHELL).then((cache) => cache.add("/")));
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== SHELL && k !== SHARE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener("fetch", (event) => {
  const { request } = event;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;

  // Share target. POST (not GET) so shared text (bank SMS with account digits and VPAs) never appears in a URL,
  // browser history or hosting logs: it's handed to the page through a one-shot cache entry it deletes on read.
  if (request.method === "POST" && url.pathname === "/share") {
    event.respondWith(
      (async () => {
        const form = await request.formData();
        const text = ["title", "text", "url"].map((k) => form.get(k)).filter((v) => typeof v === "string" && v).join(" ");
        await (await caches.open(SHARE)).put("/__shared", new Response(text.slice(0, 2000)));
        return Response.redirect("/expenses?shared=1", 303);
      })(),
    );
    return;
  }

  if (request.method !== "GET" || url.pathname.startsWith("/__/")) return; // leave Firebase Auth's handler alone

  // Pages: network first (always the latest deploy), the cached shell when offline.
  if (request.mode === "navigate") {
    event.respondWith(
      fetch(request)
        .then((response) => {
          if (response.ok) caches.open(SHELL).then((cache) => cache.put("/", response.clone()));
          return response;
        })
        .catch(() => caches.match("/")),
    );
    return;
  }

  // Everything else same-origin (hashed /assets/*, icons, manifest): serve the cached copy at once and refresh it in
  // the background (hashed assets never change, so their refresh is a no-op).
  event.respondWith(
    caches.match(request).then((cached) => {
      const network = fetch(request)
        .then((response) => {
          if (response.ok) caches.open(SHELL).then((cache) => cache.put(request, response.clone()));
          return response;
        })
        .catch(() => cached || Response.error());
      return cached || network;
    }),
  );
});
