// Application shell: shared services, hash router, menu, settings dialog.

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

const ctx = {
  store, mic, synth, toast, announce, VERSION,
  navigate: path => { location.hash = "#" + path; },
  openSettings: () => openSettings(ctx),
};

menu.append(...Object.entries(ROUTES).filter(([, r]) => r.nav).map(([id, r]) =>
  h("a", { href: "#" + id, dataset: { route: id } }, icon(r.nav.icon, 22), h("span", {}, r.nav.label))));
document.getElementById("settingsBtn").append(icon("settings", 22));
document.getElementById("settingsBtn").addEventListener("click", () => ctx.openSettings());

function parseHash() {
  let raw = decodeURIComponent(location.hash.replace(/^#\/?/, "")) || "accueil";
  const [pathPart, query = ""] = raw.split("?");
  let [id, ...rest] = pathPart.split("/");
  if (LEGACY[id]) { location.replace("#" + LEGACY[id]); return null; }
  if (!ROUTES[id]) id = "accueil";
  return { id, arg: rest.join("/") || null, query: new URLSearchParams(query) };
}

let current = null;   // { id, instance, el }
const instances = new Map();
let navToken = 0;

async function route() {
  const target = parseHash();
  if (!target) return;
  const token = ++navToken;

  if (current && current.id !== target.id) {
    try { current.instance.unmount?.(); } catch (e) { console.error(e); }
    current.el.hidden = true;
  }

  let entry = instances.get(target.id);
  if (!entry) {
    const el = h("div", { class: "view", hidden: true, id: "view-" + target.id });
    main.append(el);
    entry = { id: target.id, el, instance: null };
    instances.set(target.id, entry);
    try {
      const mod = await ROUTES[target.id].load();
      if (token !== navToken) return;
      entry.instance = mod.create(ctx);
      if (entry.instance.wide) el.classList.add("wide");
    } catch (e) {
      console.error(e);
      el.replaceChildren(h("div", { class: "notice error" }, icon("info"), "Impossible de charger cet écran. Vérifiez votre connexion puis rechargez la page."));
      entry.instance = { mount() {} };
    }
  }
  if (token !== navToken) return;

  document.getElementById("boot")?.remove();
  current = entry;
  entry.el.hidden = false;
  entry.instance.mount(entry.el, target);

  menu.querySelectorAll("a").forEach(a => {
    if (a.dataset.route === target.id) a.setAttribute("aria-current", "page"); else a.removeAttribute("aria-current");
  });
  document.title = (target.id === "accueil" ? "Violon" : ROUTES[target.id].title + " — Violon");
  announce(ROUTES[target.id].title);
  window.scrollTo(0, 0);
}

window.addEventListener("hashchange", route);
route();

// A stalled microphone must never keep running after the tab is hidden for long.
document.addEventListener("visibilitychange", () => {
  if (document.hidden) setTimeout(() => { if (document.hidden && mic.live) current?.instance.unmount?.(); }, 20000);
});

// Offline support + update prompt.
if ("serviceWorker" in navigator && location.protocol.startsWith("http")) {
  navigator.serviceWorker.register("sw.js").then(reg => {
    reg.addEventListener("updatefound", () => {
      const sw = reg.installing;
      sw?.addEventListener("statechange", () => {
        if (sw.state === "installed" && navigator.serviceWorker.controller) toast("Une nouvelle version est prête : rechargez la page.", { ms: 9000 });
      });
    });
  }).catch(() => { /* offline mode simply unavailable */ });
}

window.__violon = { ctx, route };   // handy for debugging and automated tests
