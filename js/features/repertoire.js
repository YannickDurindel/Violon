// Repertoire: searchable, filterable list of the sheet music in Partitions/,
// with favourites and a "play it" shortcut for pieces that have a playable version.

import { h, icon, clear, fmtCents } from "../core/ui.js";
import { CONFIG } from "../config.js";

const norm = s => s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();
const LICENSE = {
  public: { label: "Libre de droits", cls: "pass" },
  cc: { label: "CC BY-SA", cls: "near" },
  restricted: { label: "Usage personnel", cls: "tag" },
};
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
  let pieces = [], filter = "all", loaded = false;

  const search = h("input", { type: "search", placeholder: "Rechercher un morceau ou un compositeur…", "aria-label": "Rechercher", autocomplete: "off", oninput: render });
  const chipRow = h("div", { class: "chips", role: "group", "aria-label": "Filtres" });
  const count = h("p", { class: "small muted", style: { margin: "0 0 6px" }, "aria-live": "polite" });
  const list = h("ul", { class: "rep-list" });
  const sources = h("p", { class: "sources" },
    "Plus de partitions : ",
    h("a", { href: "https://violinsheetmusic.org/classical/", target: "_blank", rel: "noopener" }, "violinsheetmusic.org"), " · ",
    h("a", { href: "http://en.instr.scorser.com/SS/Violin/Solo/All.html", target: "_blank", rel: "noopener" }, "Scorser – violon solo"), " · ",
    h("a", { href: "https://www.mutopiaproject.org/", target: "_blank", rel: "noopener" }, "Mutopia Project"), " · ",
    h("a", { href: "https://imslp.org/", target: "_blank", rel: "noopener" }, "IMSLP"));
  const root = h("div", { class: "card" }, h("div", { class: "card-inner" },
    h("p", { class: "eyebrow" }, "Répertoire"),
    h("p", { class: "subtitle" }, "Touchez un titre pour ouvrir la partition (PDF)."),
    search, h("div", { style: { height: "10px" } }), chipRow, count, list, sources));

  function renderChips() {
    chipRow.replaceChildren(...FILTERS.filter(f => f.id !== "free" || CONFIG.showRestrictedScores).map(f =>
      h("button", { type: "button", class: "chip-btn" + (f.id === filter ? " active" : ""), "aria-pressed": f.id === filter,
        onclick: () => { filter = f.id; renderChips(); render(); } }, f.label)));
  }

  function matches(p) {
    if (!CONFIG.showRestrictedScores && p.license === "restricted") return false;
    switch (filter) {
      case "fav": return store.isFavorite(p.id);
      case "play": return !!p.song;
      case "easy": return !!p.easy;
      case "free": return p.license !== "restricted";
      case "all": return true;
      default: return p.category === filter;
    }
  }

  function render() {
    const q = norm(search.value.trim());
    const hits = pieces.filter(p => matches(p) && (!q || norm(p.title).includes(q)));
    count.textContent = `${hits.length} partition${hits.length > 1 ? "s" : ""}`;
    clear(list);
    if (!hits.length) {
      list.append(h("li", { class: "empty" }, filter === "fav" && !q ? "Pas encore de favori : touchez le cœur d'un morceau pour le retrouver ici." : "Aucun morceau trouvé."));
      return;
    }
    for (const p of hits) {
      const lic = LICENSE[p.license];
      const fav = store.isFavorite(p.id);
      list.append(h("li", {},
        h("a", { class: "rep-item", href: "Partitions/" + encodeURIComponent(p.file), target: "_blank", rel: "noopener" },
          p.title, h("small", {}, p.category, " · ", lic.label)),
        p.song ? h("a", { class: "btn secondary small", href: "#jouer/" + p.song, "aria-label": `Jouer ${p.title}` }, icon("play", 16), "Jouer") : null,
        h("button", { class: "icon-btn fav", type: "button", "aria-pressed": fav, "aria-label": (fav ? "Retirer des favoris : " : "Ajouter aux favoris : ") + p.title,
          onclick: e => { const on = store.toggleFavorite(p.id); e.currentTarget.setAttribute("aria-pressed", on); if (filter === "fav") render(); } }, icon("heart", 20))));
    }
  }

  async function load() {
    try {
      const res = await fetch("data/pieces.json");
      if (!res.ok) throw new Error(res.status);
      pieces = await res.json();
      loaded = true;
      render();
    } catch {
      list.replaceChildren(h("li", { class: "empty" }, "Impossible de charger le répertoire. Vérifiez votre connexion."));
    }
  }

  return {
    mount(el, route) {
      if (!el.firstChild) { el.append(root); renderChips(); load(); }
      if (route?.query?.get("filtre") && FILTERS.some(f => f.id === route.query.get("filtre"))) { filter = route.query.get("filtre"); renderChips(); }
      if (loaded) render();
    },
    unmount() {},
  };
}
