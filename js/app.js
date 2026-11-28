// Application shell: shared services, hash router, menu, settings dialog, offline/update plumbing.
//
// Extra services exposed on ctx for the screens (e.g. the settings screen):
//   ctx.sw.clearPdfCache()   -> Promise<number>  removes cached sheet-music PDFs, resolves with how many
//   ctx.sw.pdfCacheInfo()    -> Promise<{count, max}|null>
//   ctx.sw.checkForUpdate()  -> Promise<boolean>  true when a new version is waiting
//   ctx.sw.applyUpdate()     activates the waiting version and reloads the page
//   ctx.sw.updateReady       boolean
//   ctx.install.available    boolean: the browser offers to install the app
//   ctx.install.prompt()     -> Promise<"accepted"|"dismissed"|"unavailable">
//   ctx.install.onChange(fn) subscribe to availability changes (returns unsubscribe)

import { createStore } from "./core/store.js";
import { Mic, Synth } from "./core/audio.js";
import { h, icon, toast, announce } from "./core/ui.js";
import { openSettings } from "./features/settings.js";
import { VERSION } from "./version.js";

const store = createStore();
const mic = new Mic(() => store.settings);
const synth = new Synth();

// Lazy-loaded screens: the first paint only needs the home screen.
const ROUTES = {
  accueil:    { title: "Accueil",       load: () => import("./features/home.js") },
  accordeur:  { title: "Accordeur",     load: () => import("./features/tuner.js"),      nav: { label: "Accordeur",    icon: "tuner" } },
  entrainement:{ title: "Entraînement", load: () => import("./features/train.js"),      nav: { label: "Entraînement", icon: "train" } },
  jouer:      { title: "Jouer",         load: () => import("./features/play.js"),       nav: { label: "Jouer",        icon: "play" } },
  repertoire: { title: "Répertoire",    load: () => import("./features/repertoire.js"), nav: { label: "Répertoire",   icon: "book" } },
  progres:    { title: "Progrès",       load: () => import("./features/progress.js"),   nav: { label: "Progrès",      icon: "chart" } },
};
const LEGACY = { gammes: "entrainement/gammes", exercices: "entrainement/exercices" };

const main = document.getElementById("main");
const menu = document.getElementById("menu");

// ---------------------------------------------------------------- service worker + install

const sw = (() => {
  let reg = null;
  let waiting = null;
  let reloading = false;
  const listeners = new Set();
  const supported = "serviceWorker" in navigator && location.protocol.startsWith("http");
  let controlled = supported && !!navigator.serviceWorker.controller;

  function ask(worker, message) {
    return new Promise(resolve => {
      if (!worker) return resolve(null);
      const ch = new MessageChannel();
      const timer = setTimeout(() => resolve(null), 4000);
      ch.port1.onmessage = e => { clearTimeout(timer); resolve(e.data); };
      worker.postMessage(message, [ch.port2]);
    });
  }
  const active = () => reg?.active || navigator.serviceWorker?.controller || null;

  function offerUpdate(worker) {
    waiting = worker;
    listeners.forEach(fn => fn());
    showUpdateBar();
  }

  async function applyUpdate() {
    const w = reg?.waiting || waiting;
    if (!w || w.state === "redundant") { location.reload(); return; }
    w.postMessage({ type: "skip-waiting" });
  }

  if (supported) {
    navigator.serviceWorker.addEventListener("controllerchange", () => {
      if (!controlled) { controlled = true; return; }   // first install claiming the page: nothing to reload
      if (reloading) return;
      reloading = true;
      location.reload();
    });
    navigator.serviceWorker.register("sw.js").then(r => {
      reg = r;
      if (r.waiting && navigator.serviceWorker.controller) offerUpdate(r.waiting);
      r.addEventListener("updatefound", () => {
        const w = r.installing;
        if (!w) return;
        const check = () => { if (w.state === "installed" && navigator.serviceWorker.controller) offerUpdate(w); };
        w.addEventListener("statechange", check);
        check();
      });
    }).catch(() => { /* offline mode simply unavailable */ });
  }

  return {
    get updateReady() { return !!waiting; },
    onChange(fn) { listeners.add(fn); return () => listeners.delete(fn); },
    applyUpdate,
    async checkForUpdate() {
      if (!reg) return false;
      try { await reg.update(); } catch { /* offline */ }
      const w = reg.installing;
      if (w && !waiting) {                      // a new version is downloading: wait until it is ready
        await new Promise(res => w.addEventListener("statechange", () => { if (w.state !== "installing") res(); }));
      }
      if (!waiting && reg.waiting && navigator.serviceWorker.controller) offerUpdate(reg.waiting);
      return !!waiting;
    },
    async clearPdfCache() { const r = await ask(active(), { type: "clear-pdf-cache" }); return r?.removed ?? 0; },
    async pdfCacheInfo() { return ask(active(), { type: "pdf-cache-info" }); },
  };
})();

const install = (() => {
  let deferred = null;
  const listeners = new Set();
  const notify = () => listeners.forEach(fn => fn());
  window.addEventListener("beforeinstallprompt", e => { e.preventDefault(); deferred = e; notify(); });
  window.addEventListener("appinstalled", () => { deferred = null; notify(); toast("Violon est installé.", { kind: "success" }); });
  return {
    get available() { return !!deferred; },
    onChange(fn) { listeners.add(fn); return () => listeners.delete(fn); },
    async prompt() {
      if (!deferred) return "unavailable";
      const ev = deferred; deferred = null; notify();
      ev.prompt();
      try { return (await ev.userChoice).outcome; } catch { return "dismissed"; }
    },
  };
})();

/** Persistent (not auto-dismissed) "new version" bar with a reload button. */
function showUpdateBar() {
  if (document.getElementById("update-bar")) return;
  let host = document.getElementById("toasts");
  if (!host) { host = h("div", { id: "toasts", class: "toasts" }); document.body.append(host); }
  host.append(h("div", { id: "update-bar", class: "toast success", role: "status", style: { pointerEvents: "auto", display: "flex", gap: "12px", alignItems: "center", justifyContent: "space-between" } },
    h("span", {}, "Une nouvelle version de Violon est prête."),
    h("button", { type: "button", class: "btn small", onclick: () => sw.applyUpdate() }, "Recharger")));
}

// ---------------------------------------------------------------- context

const ctx = {
  store, mic, synth, toast, announce, VERSION, sw, install,
  navigate: path => { location.hash = "#" + path; },
  openSettings: () => openSettings(ctx),
};

menu.append(...Object.entries(ROUTES).filter(([, r]) => r.nav).map(([id, r]) =>
  h("a", { href: "#" + id, dataset: { route: id } }, icon(r.nav.icon, 22), h("span", {}, r.nav.label))));
document.getElementById("settingsBtn").append(icon("settings", 22));
document.getElementById("settingsBtn").addEventListener("click", () => ctx.openSettings());

// The skip link must not touch the hash (that is the router's state).
document.querySelector(".skip")?.addEventListener("click", e => { e.preventDefault(); main.focus(); });

// ---------------------------------------------------------------- router

const safeDecode = s => { try { return decodeURIComponent(s); } catch { return s; } };

function parseHash() {
  const raw = location.hash.replace(/^#\/?/, "");
  const [pathPart, ...q] = raw.split("?");
  const query = new URLSearchParams(q.join("?"));
  const [first, ...rest] = pathPart.split("/").map(safeDecode);
  let id = first || "accueil";
  if (Object.hasOwn(LEGACY, id)) { location.replace("#" + LEGACY[id]); return null; }
  if (!Object.hasOwn(ROUTES, id)) {
    if (id !== "accueil") history.replaceState(null, "", "#accueil");   // unknown route: back to home
    id = "accueil";
    return { id, arg: null, query: new URLSearchParams() };
  }
  return { id, arg: rest.join("/") || null, query };
}

let current = null;        // { id, instance, el }
const entries = new Map(); // id -> { id, el, instance }   (only fully working screens live here)
const loading = new Map(); // id -> Promise<module>        (failures are dropped so they can be retried)
let navToken = 0;
let firstRoute = true;
let resuming = false;     // re-mounting after a long time in the background: do not steal focus

function loadModule(id) {
  let p = loading.get(id);
  if (!p) {
    p = ROUTES[id].load();
    loading.set(id, p);
    p.catch(() => { if (loading.get(id) === p) loading.delete(id); });
  }
  return p;
}

function leave() {
  if (!current) return;
  try { current.instance.unmount?.(); } catch (e) { console.error(e); }
  current.el.hidden = true;
  current = null;
}

/** Friendly error screen inside `el`, with a retry button. */
function showError(el, message, retry) {
  el.replaceChildren(h("div", { class: "notice error", role: "alert" }, icon("info"),
    h("div", {}, h("p", {}, message),
      h("div", { class: "btn-row" },
        h("button", { type: "button", class: "btn", onclick: retry }, "Réessayer"),
        h("button", { type: "button", class: "btn secondary", onclick: () => location.reload() }, "Recharger la page")))));
}

function viewElement(id) {
  let el = main.querySelector(`#view-${id}`);
  if (!el) { el = h("div", { class: "view", hidden: true, id: "view-" + id }); main.append(el); }
  return el;
}

async function route() {
  const target = parseHash();
  if (!target) return;
  const token = ++navToken;
  const sameScreen = current && current.id === target.id;
  if (!sameScreen) leave();
  for (const v of main.querySelectorAll(":scope > .view:not(#boot)")) v.hidden = true;   // e.g. a screen still loading

  let entry = entries.get(target.id);
  if (!entry) {
    const el = viewElement(target.id);
    el.replaceChildren(h("p", { class: "muted center", role: "status" }, "Chargement…"));
    el.hidden = false;
    try {
      const mod = await loadModule(target.id);
      if (!entries.has(target.id)) {
        const instance = mod.create(ctx);
        el.replaceChildren();
        if (instance.wide) el.classList.add("wide");
        entries.set(target.id, { id: target.id, el, instance });
      }
    } catch (e) {
      console.error(e);
      if (token !== navToken) return;
      showError(el, "Impossible de charger cet écran. Vérifiez votre connexion puis réessayez.", () => route());
      document.getElementById("boot")?.remove();
      return;
    }
    entry = entries.get(target.id);
  }
  if (token !== navToken) { if (entry && current !== entry) entry.el.hidden = true; return; }

  document.getElementById("boot")?.remove();
  current = entry;
  entry.el.hidden = false;
  try {
    entry.instance.mount(entry.el, target);
  } catch (e) {
    console.error(e);
    try { entry.instance.unmount?.(); } catch { /* ignore */ }
    entries.delete(target.id);          // next visit builds a fresh instance
    current = null;
    showError(entry.el, "Cet écran a rencontré un problème.", () => route());
  }

  menu.querySelectorAll("a").forEach(a => {
    if (a.dataset.route === target.id) a.setAttribute("aria-current", "page"); else a.removeAttribute("aria-current");
  });
  document.title = (target.id === "accueil" ? "Violon" : ROUTES[target.id].title + " — Violon");
  announce(ROUTES[target.id].title);
  window.scrollTo(0, 0);
  if (!firstRoute && !sameScreen && !resuming) moveFocus(entry.el);
  firstRoute = false;
  resuming = false;
}

/** After a navigation, keyboard and screen-reader users start at the new content. */
function moveFocus(el) {
  if (el.contains(document.activeElement) && document.activeElement !== el) return;   // the screen managed focus itself
  const heading = el.querySelector("h1");
  const target = heading || main;
  if (heading && !heading.hasAttribute("tabindex")) heading.setAttribute("tabindex", "-1");
  target.focus({ preventScroll: true });
}

window.addEventListener("hashchange", route);
route();

// ---------------------------------------------------------------- visibility policy

// A microphone must never keep running while the tab is hidden for long: after 20 s the
// current screen is unmounted (which stops the mic) and it is mounted again on return.
let hideTimer = null;
let suspended = false;
document.addEventListener("visibilitychange", () => {
  if (document.hidden) {
    clearTimeout(hideTimer);
    hideTimer = setTimeout(() => {
      if (document.hidden && mic.live && current) { suspended = true; leave(); }
    }, 20000);
  } else {
    clearTimeout(hideTimer);
    if (suspended) { suspended = false; resuming = true; route(); }
  }
});

// ---------------------------------------------------------------- error boundary

let lastReport = 0;
function report(message) {
  if (/ResizeObserver loop/.test(message || "")) return;
  const now = Date.now();
  if (now - lastReport < 10000) return;
  lastReport = now;
  toast("Un problème est survenu. Si l'écran ne répond plus, rechargez la page.", { kind: "error", ms: 7000 });
}
window.addEventListener("error", e => report(e.message));
window.addEventListener("unhandledrejection", e => report(String(e.reason?.message || e.reason)));

window.__violon = { ctx, route };   // handy for debugging and automated tests
