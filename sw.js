// Service worker: makes the app work offline.
//  - the app shell (HTML/CSS/JS/data/MIDI) is cached at install;
//  - sheet-music PDFs are cached the first time they are opened (they are large);
//  - network-first for the shell so a new deploy shows up on the next visit.
const VERSION = "1.0.0";
const SHELL_CACHE = `violon-shell-${VERSION}`;
const PDF_CACHE = "violon-pdf-v1";

const SHELL = [
  "./", "index.html", "manifest.webmanifest", "css/base.css", "css/components.css", "css/views/home.css", "css/views/tuner.css", "css/views/train.css", "css/views/play.css", "css/views/repertoire.css", "css/views/progress.css", "css/views/settings.css",
  "js/app.js", "js/version.js", "js/config.js",
  "js/core/music.js", "js/core/pitch.js", "js/core/detect.js", "js/core/audio.js", "js/core/store.js", "js/core/ui.js",
  "js/play/song.js", "js/play/midi.js", "js/play/judge.js", "js/play/session.js", "js/play/virtual.js", "js/play/renderer.js", "js/play/library.js",
  "js/features/home.js", "js/features/tuner.js", "js/features/train.js", "js/features/play.js",
  "js/features/repertoire.js", "js/features/progress.js", "js/features/settings.js",
  "data/songs.json", "data/pieces.json",
  "Midi/soldiers-joy.mid", "Midi/red-apple-rag.mid", "Midi/gounod-ave-maria.mid", "Midi/pachelbel-canon.mid", "Midi/martini-gavotte.mid",
  "icons/icon.svg", "icons/icon-192.png", "icons/icon-512.png",
  "js/play/engrave.js",
  "js/play/staff.js",
  "assets/fonts/Bravura-subset.woff2",
];

self.addEventListener("install", e => {
  e.waitUntil(caches.open(SHELL_CACHE).then(c => c.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener("activate", e => {
  e.waitUntil(caches.keys()
    .then(keys => Promise.all(keys.filter(k => k.startsWith("violon-shell-") && k !== SHELL_CACHE).map(k => caches.delete(k))))
    .then(() => self.clients.claim()));
});

self.addEventListener("fetch", e => {
  const req = e.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);
  if (url.origin !== location.origin) return;

  if (url.pathname.includes("/Partitions/")) {            // PDFs: cache on first open
    e.respondWith(caches.open(PDF_CACHE).then(async c => {
      const hit = await c.match(req);
      if (hit) return hit;
      const res = await fetch(req);
      if (res.ok && res.status === 200) c.put(req, res.clone());
      return res;
    }));
    return;
  }
  // shell: network first, fall back to cache (offline)
  e.respondWith(fetch(req).then(res => {
    if (res.ok) { const copy = res.clone(); caches.open(SHELL_CACHE).then(c => c.put(req, copy)); }
    return res;
  }).catch(() => caches.match(req).then(r => r || caches.match("index.html"))));
});
