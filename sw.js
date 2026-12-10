// Inventra service worker — lets the app open offline.
// Pages and scripts are loaded fresh from the network when online
// (so updates show at once) and from the cache when offline.
// Supabase data is never cached here: it needs a logged-in session.
const CACHE_NAME = "inventra-v4";

const FILES_TO_CACHE = [
  "./", "./index.html", "./Stock.html", "./Sell.html", "./sales_report.html", "./debts.html",
  "./manage_user.html", "./user_stock.html", "./admin_dashboard.html", "./user_dashboard.html",
  "./manifest.json", "./modal.js", "./css/inventra-extra.css",
  "./js/app.js", "./js/calc.js", "./js/login.js", "./js/stock.js", "./js/user_stock.js", "./js/sell.js",
  "./js/reports.js", "./js/debts.js", "./js/users.js", "./js/dashboard.js",
  "https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.120.0/dist/umd/supabase.js",
  "./icons/icon-72.png", "./icons/icon-96.png", "./icons/icon-128.png",
  "./icons/icon-144.png", "./icons/icon-192.png", "./icons/icon-512.png"
];

self.addEventListener("install", event => {
  event.waitUntil(
    caches.open(CACHE_NAME).then(cache =>
      Promise.allSettled(FILES_TO_CACHE.map(f => cache.add(f).catch(err => console.warn("Could not cache:", f, err))))
    )
  );
  self.skipWaiting();
});

self.addEventListener("activate", event => {
  event.waitUntil(
    caches.keys().then(keys => Promise.all(keys.filter(k => k !== CACHE_NAME).map(k => caches.delete(k))))
  );
  self.clients.claim();
});

self.addEventListener("fetch", event => {
  const req = event.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);
  if (url.hostname.endsWith("supabase.co")) return;          // live data / login: never cached

  event.respondWith(
    fetch(req).then(res => {
      if (res && res.ok && (url.origin === location.origin || url.hostname === "cdn.jsdelivr.net" || url.hostname === "cdnjs.cloudflare.com")) {
        const copy = res.clone();
        caches.open(CACHE_NAME).then(c => c.put(req, copy));
      }
      return res;
    }).catch(() =>
      caches.match(req, { ignoreSearch: true }).then(cached => cached || (req.mode === "navigate"
        ? new Response(`<!DOCTYPE html><html><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1">
          <title>Offline – Inventra</title><style>body{font-family:Arial,sans-serif;background:#f4f6f9;display:flex;flex-direction:column;
          align-items:center;justify-content:center;min-height:100vh;text-align:center;padding:24px}h1{color:#0f172a}p{color:#64748b}
          a{background:#2563eb;color:#fff;padding:12px 28px;border-radius:10px;text-decoration:none;font-weight:700}</style></head>
          <body><div style="font-size:72px">📦</div><h1>Inventra</h1><p>You are offline.<br>Previously opened pages are still available.</p>
          <a href="./index.html">Open App</a></body></html>`, { status: 200, headers: { "Content-Type": "text/html" } })
        : Response.error()))
    )
  );
});
