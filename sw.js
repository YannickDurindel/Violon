// Service worker: makes Violon work offline.
//
// Strategy
//  - Shell (HTML/CSS/JS/data/MIDI/icons) is precached into a cache named after VERSION and served
//    cache-first from THAT cache only, so an old app.js can never meet a new lazily-loaded module.
//  - A new version installs in the background and WAITS: the page asks the user to reload, then
//    posts {type:"skip-waiting"}. (Bump VERSION here and in js/version.js on every release; a test
//    checks they match.)
//  - Anything same-origin that is not precached: network first with a short timeout, then cache.
//  - Sheet-music PDFs: cached on first open in a bounded (LRU) cache; Range requests are answered
//    from the cache; on a miss the whole file is fetched, cached, then sliced (a 206 is never stored).
//
// Messages (page -> worker). Replies go through the MessageChannel port in event.ports[0]:
//    {type:"skip-waiting"}            activate the waiting worker
//    {type:"get-version"}             -> {version}
//    {type:"clear-pdf-cache"}         -> {ok:true, removed:n}
//    {type:"pdf-cache-info"}          -> {count, max}
//
// To add a file to the offline shell, add ONE line to SHELL (or OPTIONAL when it is allowed to be
// missing). Files that are not listed still get cached after their first successful online load.

const VERSION = "1.2.0";
const SHELL_CACHE = `violon-shell-${VERSION}`;
const PDF_CACHE = "violon-pdf-v1";
const PDF_MAX_ENTRIES = 60;
const STRIPS_CACHE = "violon-strips-v1";
const STRIPS_MAX_ENTRIES = 700;
const NETWORK_TIMEOUT_MS = 4000;

// Required: if one of these cannot be fetched the install fails (and is retried later).
const SHELL = [
  "./",
  "index.html",
  "404.html",
  "legal/conditions.html",
  "legal/confidentialite.html",
  "legal/credits.html",
  "accordeur.html",
  "gammes.html",
  "manifest.webmanifest",
  "css/base.css",
  "css/components.css",
  "css/views/home.css",
  "css/views/tuner.css",
  "css/views/train.css",
  "css/views/play.css",
  "css/views/repertoire.css",
  "css/views/progress.css",
  "css/views/settings.css",
  "js/boot.js",
  "js/app.js",
  "js/version.js",
  "js/config.js",
  "js/core/music.js",
  "js/core/pitch.js",
  "js/core/detect.js",
  "js/core/audio.js",
  "js/core/store.js",
  "js/core/ui.js",
  "js/play/song.js",
  "js/play/midi.js",
  "js/play/judge.js",
  "js/play/session.js",
  "js/play/virtual.js",
  "js/play/renderer.js",
  "js/play/engrave.js",
  "js/play/staff.js",
  "js/play/stripplayer.js",
  "assets/fonts/Bravura-OFL.txt",
  "assets/fonts/Bravura-subset.woff2",
  "js/play/library.js",
  "js/features/home.js",
  "js/features/tuner.js",
  "js/features/train.js",
  "js/features/play.js",
  "js/features/repertoire.js",
  "js/features/progress.js",
  "js/features/settings.js",
  "data/songs.json",
  "data/pieces.json",
  "data/strips/index.json",
  "Midi/soldiers-joy.mid",
  "Midi/red-apple-rag.mid",
  "Midi/gounod-ave-maria.mid",
  "Midi/pachelbel-canon.mid",
  "Midi/martini-gavotte.mid",
  "icons/icon.svg",
  "icons/icon-180.png",
  "icons/icon-192.png",
  "icons/icon-512.png",
  "icons/icon-maskable-512.png",
];

// Nice to have: a failure here never blocks the install.
const OPTIONAL = [
  "icons/screenshot-wide.png",
  "icons/screenshot-narrow.png",
];

self.addEventListener("install", e => {
  e.waitUntil((async () => {
    const cache = await caches.open(SHELL_CACHE);
    const add = url => cache.add(new Request(url, { cache: "reload" }));
    await Promise.all(SHELL.map(add));                       // any failure rejects -> install retried
    await Promise.allSettled(OPTIONAL.map(add));
    // No skipWaiting() here: the page decides when to switch (see "skip-waiting" message).
  })());
});

self.addEventListener("activate", e => {
  e.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(keys.filter(k => k.startsWith("violon-shell-") && k !== SHELL_CACHE).map(k => caches.delete(k)));
    await self.clients.claim();
  })());
});

self.addEventListener("message", e => {
  const msg = e.data || {};
  const reply = data => { try { e.ports[0] ? e.ports[0].postMessage(data) : e.source?.postMessage(data); } catch { /* client gone */ } };
  if (msg.type === "skip-waiting") { self.skipWaiting(); return; }
  if (msg.type === "get-version") { reply({ version: VERSION }); return; }
  if (msg.type === "clear-pdf-cache") {
    e.waitUntil((async () => {
      let removed = 0;
      if (await caches.has(PDF_CACHE)) { removed = (await (await caches.open(PDF_CACHE)).keys()).length; await caches.delete(PDF_CACHE); }
      reply({ ok: true, removed });
    })());
    return;
  }
  if (msg.type === "pdf-cache-info") {
    e.waitUntil((async () => {
      const count = (await caches.has(PDF_CACHE)) ? (await (await caches.open(PDF_CACHE)).keys()).length : 0;
      reply({ count, max: PDF_MAX_ENTRIES });
    })());
  }
});

self.addEventListener("fetch", e => {
  const req = e.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);
  if (url.origin !== location.origin) return;

  if (url.pathname.includes("/Partitions/")) { e.respondWith(pdf(req)); return; }
  if (/\/strips\//.test(url.pathname) && !SHELL_URLS.has(new URL(url.pathname, url.origin).href)) { e.respondWith(strips(req)); return; }
  e.respondWith(shell(req));
});

/** fetch() that gives up after `ms` so a flaky connection falls back to the cache. */
function fetchWithTimeout(req, ms = NETWORK_TIMEOUT_MS) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), ms);
  return fetch(req, { signal: ctrl.signal }).finally(() => clearTimeout(timer));
}

const SHELL_URLS = new Set(SHELL.concat(OPTIONAL).map(u => new URL(u, self.registration.scope).href));
const SW_URL = new URL("sw.js", self.registration.scope).href;

async function shell(req) {
  const cache = await caches.open(SHELL_CACHE);
  const u = new URL(req.url); u.search = ""; u.hash = "";
  if (SHELL_URLS.has(u.href)) {                              // precached: cache-first, version-consistent
    const hit = await cache.match(u.href);
    if (hit) return hit;
  }
  try {                                                      // anything else: network first, short timeout
    const res = await fetchWithTimeout(req);
    if (res.ok && res.status === 200 && u.href !== SW_URL) cache.put(req, res.clone()).catch(() => {});
    return res;
  } catch {
    const hit = await cache.match(req, { ignoreSearch: true });
    if (hit) return hit;
    // Offline and not cached. A page navigation gets the app (it routes by hash);
    // a script/JSON/image request gets a real error instead of a misleading index.html.
    if (req.mode === "navigate") return (await cache.match("index.html")) || Response.error();
    return Response.error();
  }
}

async function pdf(req) {
  const cache = await caches.open(PDF_CACHE);
  const range = req.headers.get("range");
  const hit = await cache.match(req.url);
  if (hit) {
    cache.put(req.url, hit.clone()).catch(() => {});         // re-insert: Cache.keys() order = least recently used first
    return range ? sliceResponse(hit, range) : hit;
  }
  // Miss. A Range request fetches the whole file (so it can be cached), then answers with the slice.
  const res = await fetch(range ? req.url : req);
  if (res.ok && res.status === 200) {
    try { await cache.put(req.url, res.clone()); await evict(cache); } catch { /* quota: still serve it */ }
    return range ? sliceResponse(res, range) : res;
  }
  return res;
}

/** PDF strips (strips/<id>/<n>.webp and data/strips/<id>.json): cached on first use, bounded LRU. */
async function strips(req) {
  const cache = await caches.open(STRIPS_CACHE);
  const hit = await cache.match(req.url);
  if (hit) { cache.put(req.url, hit.clone()).catch(() => {}); return hit; }
  const res = await fetch(req);
  if (res.ok && res.status === 200) {
    try { await cache.put(req.url, res.clone()); await evict(cache, STRIPS_MAX_ENTRIES); } catch { /* quota: still serve it */ }
  }
  return res;
}

async function evict(cache, max = PDF_MAX_ENTRIES) {
  const keys = await cache.keys();
  for (const k of keys.slice(0, Math.max(0, keys.length - max))) await cache.delete(k);
}

async function sliceResponse(res, rangeHeader) {
  const m = /^bytes=(\d*)-(\d*)$/.exec(rangeHeader.trim());
  const buf = await res.clone().arrayBuffer();
  if (!m || (m[1] === "" && m[2] === "")) return res;
  const size = buf.byteLength;
  let start = m[1] === "" ? Math.max(0, size - Number(m[2])) : Number(m[1]);
  let end = m[1] === "" || m[2] === "" ? size - 1 : Math.min(Number(m[2]), size - 1);
  if (start >= size || start > end) return new Response(null, { status: 416, headers: { "Content-Range": `bytes */${size}` } });
  return new Response(buf.slice(start, end + 1), {
    status: 206,
    headers: {
      "Content-Type": res.headers.get("Content-Type") || "application/pdf",
      "Content-Range": `bytes ${start}-${end}/${size}`,
      "Content-Length": String(end - start + 1),
      "Accept-Ranges": "bytes",
    },
  });
}
