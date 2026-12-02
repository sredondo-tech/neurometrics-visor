/* NeuroMetrics · visor de la tablet: funciona sin red.
   Los ficheros del visor se guardan al instalarlo y se sirven desde la tablet;
   si hay red, se actualizan por detrás para la próxima vez. Los datos de las
   sesiones y los vídeos no pasan por aquí (van en IndexedDB). */
const CACHE = "nm-visor-v2";
const SHELL = ["./", "index.html", "visor.css", "visor.js", "plotly.min.js", "manifest.webmanifest",
               "icons/icon_192.png", "icons/icon_512.png", "icons/icon_180.png", "fonts/SourceSans3-Variable-latin.woff2"];

self.addEventListener("install", (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener("activate", (e) => {
  e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
    .then(() => self.clients.claim()));
});

self.addEventListener("fetch", (e) => {
  const req = e.request;
  if (req.method !== "GET" || new URL(req.url).origin !== self.location.origin) return;
  e.respondWith(caches.open(CACHE).then(async (c) => {
    const hit = await c.match(req, { ignoreSearch: true });
    const net = fetch(req).then((r) => { if (r && r.ok) c.put(req, r.clone()); return r; }).catch(() => null);
    if (hit) { e.waitUntil(net); return hit; }
    const r = await net;
    return r || (req.mode === "navigate" ? c.match("index.html") : Response.error());
  }));
});
