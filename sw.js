// Inventra service worker — makes pages open instantly and work offline.
//
// Pages, scripts, styles and the pinned libraries are served straight from
// this device's cache, and refreshed from the server in the background, so
// moving between pages never waits for the network. When a new version of
// Inventra is put on the server, bump CACHE_NAME: every device downloads
// the new set once and uses it from the next page opened.
//
// Supabase data and logins are NEVER cached here.
const CACHE_NAME = "inventra-v6";

const FILES_TO_CACHE = [
  "./", "./index.html", "./register.html", "./Stock.html", "./Sell.html", "./sales_report.html", "./debts.html",
  "./manage_user.html", "./user_stock.html", "./admin_dashboard.html", "./user_dashboard.html",
  "./settings.html", "./platform.html", "./manifest.json", "./modal.js", "./css/inventra-extra.css",
  "./js/app.js", "./js/calc.js", "./js/login.js", "./js/register.js", "./js/stock.js", "./js/user_stock.js", "./js/sell.js",
  "./js/reports.js", "./js/debts.js", "./js/users.js", "./js/dashboard.js", "./js/settings.js", "./js/platform.js",
  "https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.120.0/dist/umd/supabase.js",
  "https://cdn.jsdelivr.net/npm/@tabler/icons-webfont@3.57.0/dist/tabler-icons.min.css",
  "./icons/icon-72.png", "./icons/icon-96.png", "./icons/icon-128.png",
  "./icons/icon-144.png", "./icons/icon-192.png", "./icons/icon-512.png"
];
const CDN = ["cdn.jsdelivr.net", "cdnjs.cloudflare.com"];

self.addEventListener("install", event => {
  event.waitUntil(
    caches.open(CACHE_NAME).then(cache =>
      Promise.allSettled(FILES_TO_CACHE.map(f => cache.add(new Request(f, { cache: "reload" })).catch(err => console.warn("Could not cache:", f, err))))
    )
  );
  self.skipWaiting();
});

self.addEventListener("activate", event => {
  event.waitUntil(
    caches.keys().then(keys => Promise.all(keys.filter(k => k !== CACHE_NAME).map(k => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

function offlinePage() {
  return new Response(`<!DOCTYPE html><html><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1">
    <title>Offline – Inventra</title><style>body{font-family:Arial,sans-serif;background:#f4f6f9;display:flex;flex-direction:column;
    align-items:center;justify-content:center;min-height:100vh;text-align:center;padding:24px}h1{color:#0f172a}p{color:#64748b}
    a{background:#2563eb;color:#fff;padding:12px 28px;border-radius:10px;text-decoration:none;font-weight:700}</style></head>
    <body><div style="font-size:72px">📦</div><h1>Inventra</h1><p>You are offline.<br>Previously opened pages are still available.</p>
    <a href="./index.html">Open App</a></body></html>`, { status: 200, headers: { "Content-Type": "text/html" } });
}

self.addEventListener("fetch", event => {
  const req = event.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);
  if (url.hostname.endsWith("supabase.co")) return;                       // live data / login: never cached
  const ours = url.origin === location.origin || CDN.includes(url.hostname);
  if (!ours) return;

  // Serve the saved copy immediately; fetch a fresh copy in the background for next time.
  event.respondWith((async () => {
    const cache = await caches.open(CACHE_NAME);
    const cached = await cache.match(req, { ignoreSearch: url.origin === location.origin });
    const network = fetch(req).then(res => {
      if (res && res.ok && (res.type === "basic" || res.type === "cors")) cache.put(req, res.clone());
      return res;
    }).catch(() => null);
    if (cached) { event.waitUntil(network); return cached; }
    const res = await network;
    if (res) return res;
    return req.mode === "navigate" ? offlinePage() : Response.error();
  })());
});
