// Repertoire: searchable, filterable list of the sheet music in Partitions/,
// with favourites and a "play it" shortcut for pieces that have a playable version.

import { h, icon, clear } from "../core/ui.js";
import { PERSIST_MESSAGE } from "../core/store.js";
import * as config from "../config.js";

const { CONFIG } = config;

/**
 * Is this piece listed in the current build? The rule lives in config.js (isListable, from the
 * licensing unit). In a commercial build (showRestrictedScores = false) restricted AND unknown
 * licences are hidden. TODO after the licensing PR merges: drop the `?.` fallback.
 */
export function listable(p) {
  if (CONFIG.showRestrictedScores) return true;
  if (p.license !== "public" && p.license !== "cc") return false;
  return config.isListable ? config.isListable(p) : true;
}

/** Accent- and case-insensitive form used for searching ("Dvořák" matches "dvorak"). */
export const norm = s => String(s ?? "").normalize("NFD").replace(/[̀-ͯ]/g, "")
  .replace(/œ/gi, "oe").replace(/æ/gi, "ae").replace(/ø/gi, "o").replace(/ł/gi, "l").replace(/ß/g, "ss").toLowerCase();

/** Titles follow the "Composer – Title" convention; pieces.json has no composer field. */
export function composerOf(title) {
  const m = /^(.+?)\s[–—-]\s.+$/.exec(String(title ?? ""));
  return m ? m[1].trim() : "";
}

const LICENSE = {
  public: { label: "Libre de droits", cls: "pass" },
  cc: { label: "CC BY-SA", cls: "near" },
  restricted: { label: "Usage personnel", cls: "tag" },
};
const licenseOf = p => LICENSE[p.license] ?? { label: "Licence non précisée", cls: "tag" };

const FILTERS = [
  { id: "all", label: "Tout" },
  { id: "fav", label: "★ Favoris" },
  { id: "play", label: "▶ Jouables" },
  { id: "easy", label: "Faciles" },
  { id: "Classique", label: "Classique" },
  { id: "Pop & films", label: "Pop & films" },
  { id: "Noël", label: "Noël" },
  { id: "Folk", label: "Folk" },
  { id: "free", label: "Libres de droits" },
];

export function create(ctx) {
  const { store } = ctx;
  let pieces = [], filter = "all", loaded = false, loading = false;

  const search = h("input", { type: "search", placeholder: "Rechercher un titre ou un compositeur…", "aria-label": "Rechercher un titre ou un compositeur", autocomplete: "off", spellcheck: "false", oninput: render });
  const chipRow = h("div", { class: "chips", role: "group", "aria-label": "Filtres" });
  const count = h("p", { class: "small muted rep-count", "aria-live": "polite" });
  const list = h("ul", { class: "rep-list", "aria-label": "Partitions" });
  const sources = h("p", { class: "sources" },
    "Plus de partitions : ",
    h("a", { href: "https://violinsheetmusic.org/classical/", target: "_blank", rel: "noopener" }, "violinsheetmusic.org"), " · ",
    h("a", { href: "http://en.instr.scorser.com/SS/Violin/Solo/All.html", target: "_blank", rel: "noopener" }, "Scorser – violon solo"), " · ",
    h("a", { href: "https://www.mutopiaproject.org/", target: "_blank", rel: "noopener" }, "Mutopia Project"), " · ",
    h("a", { href: "https://imslp.org/", target: "_blank", rel: "noopener" }, "IMSLP"));
  const root = h("div", { class: "card" }, h("div", { class: "card-inner" },
    h("h1", { class: "eyebrow" }, "Répertoire"),
    h("p", { class: "subtitle" }, "Touchez un titre pour ouvrir la partition (PDF)."),
    search, chipRow, count, list, sources));

  let selfChange = false;   // our own favourite toggles update their button in place (keeps keyboard focus)
  store.subscribe(() => { if (!selfChange && loaded && root.isConnected && !root.closest("[hidden]")) render(); if (store.consumePersistWarning()) ctx.toast(PERSIST_MESSAGE, { kind: "error", ms: 8000 }); });

  function renderChips() {
    chipRow.replaceChildren(...FILTERS.filter(f => f.id !== "free" || CONFIG.showRestrictedScores).map(f =>
      h("button", { type: "button", class: "chip-btn" + (f.id === filter ? " active" : ""), "aria-pressed": f.id === filter ? "true" : "false", dataset: { filter: f.id },
        onclick: () => { filter = f.id; renderChips(); render(); } }, f.label)));
  }

  function matches(p) {
    if (!listable(p)) return false;
    switch (filter) {
      case "fav": return store.isFavorite(p.id);
      case "play": return !!p.song;
      case "easy": return !!p.easy;
      case "free": return p.license !== "restricted";
      case "all": return true;
      default: return p.category === filter;
    }
  }

  const favLabel = (on, p) => (on ? "Retirer des favoris : " : "Ajouter aux favoris : ") + p.title;

  function favButton(p) {
    let on = store.isFavorite(p.id);
    const btn = h("button", { class: "icon-btn fav", type: "button", "aria-pressed": String(on), "aria-label": favLabel(on, p), title: on ? "Retirer des favoris" : "Ajouter aux favoris",
      onclick: () => {
        selfChange = true;
        try { on = store.toggleFavorite(p.id); } finally { selfChange = false; }
        btn.setAttribute("aria-pressed", String(on));
        btn.setAttribute("aria-label", favLabel(on, p));
        btn.title = on ? "Retirer des favoris" : "Ajouter aux favoris";
        if (filter === "fav") render();
      } }, icon("heart", 20));
    return btn;
  }

  function render() {
    if (!loaded) return;
    const tokens = norm(search.value).split(/\s+/).filter(Boolean);
    const hits = pieces.filter(p => matches(p) && tokens.every(t => p._hay.includes(t)));
    count.textContent = `${hits.length} partition${hits.length > 1 ? "s" : ""}`;
    clear(list);
    if (!hits.length) {
      list.append(h("li", { class: "empty" }, filter === "fav" && !tokens.length ? "Pas encore de favori : touchez le cœur d'un morceau pour le retrouver ici."
        : tokens.length ? `Aucun morceau pour « ${search.value.trim()} ». Essayez un autre nom ou retirez un filtre.` : "Aucun morceau dans cette catégorie."));
      return;
    }
    for (const p of hits) {
      const lic = licenseOf(p);
      list.append(h("li", {},
        h("a", { class: "rep-item", href: "Partitions/" + encodeURIComponent(p.file), target: "_blank", rel: "noopener" },
          p.title, h("small", {}, p.category, " · ", lic.label)),
        p.song ? h("a", { class: "btn secondary small", href: "#jouer/" + p.song, "aria-label": `Jouer ${p.title}` }, icon("play", 16), "Jouer") : null,
        favButton(p)));
    }
  }

  async function load() {
    if (loading || loaded) return;
    loading = true;
    list.replaceChildren(h("li", { class: "empty", role: "status" }, "Chargement du répertoire…"));
    try {
      const res = await fetch("data/pieces.json");
      if (!res.ok) throw new Error(res.status);
      const data = await res.json();
      if (!Array.isArray(data)) throw new Error("format");
      pieces = data.filter(p => p && typeof p.id === "string" && typeof p.title === "string" && typeof p.file === "string")
        .map(p => ({ ...p, _hay: norm(`${p.title} ${p.composer || composerOf(p.title)} ${p.category ?? ""}`) }));
      loaded = true;
      render();
    } catch {
      count.textContent = "";
      list.replaceChildren(h("li", { class: "empty" }, "Impossible de charger le répertoire. Vérifiez votre connexion.",
        h("div", {}, h("button", { class: "btn secondary small", type: "button", onclick: () => load() }, "Réessayer"))));
    } finally { loading = false; }
  }

  return {
    mount(el, route) {
      if (!el.firstChild) { el.append(root); renderChips(); load(); }
      const f = route?.query?.get("filtre");
      if (f && FILTERS.some(x => x.id === f)) { filter = f; renderChips(); }
      if (loaded) render();
    },
    unmount() {},
  };
}
