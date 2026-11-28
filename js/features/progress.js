// Progress: streak, practice time this week, best scores per song, recent sessions.

import { h, icon, stars } from "../core/ui.js";
import { PERSIST_MESSAGE } from "../core/store.js";
import { loadCatalog } from "../play/library.js";

const DAYS = ["D", "L", "M", "M", "J", "V", "S"];
const DAY_NAMES = ["dimanche", "lundi", "mardi", "mercredi", "jeudi", "vendredi", "samedi"];
const KIND = { scales: "Gammes", exercises: "Exercices" };
const MODE = { tempo: "Tempo", wait: "Attente" };

const fmtDate = ts => new Date(ts).toLocaleDateString("fr-FR", { day: "numeric", month: "short" });
function fmtDuration(sec) {
  if (sec < 60) return `${sec} s`;
  const m = Math.round(sec / 60);
  return m < 60 ? `${m} min` : `${Math.floor(m / 60)} h ${String(m % 60).padStart(2, "0")}`;
}

export function create(ctx) {
  const { store } = ctx;
  const root = h("div");
  let titles = null;
  let renderToken = 0;

  async function titleMap() {
    if (titles) return titles;
    try {
      const cat = await loadCatalog({ fetchJson: p => fetch(p).then(r => { if (!r.ok) throw new Error(r.status); return r.json(); }) });
      titles = Object.fromEntries(cat.map(e => [e.id, e.title]));
    } catch { titles = null; return {}; }
    return titles;
  }

  store.subscribe(() => { if (root.isConnected && !root.closest("[hidden]")) render(); if (store.consumePersistWarning()) ctx.toast(PERSIST_MESSAGE, { kind: "error", ms: 8000 }); });

  function sessionLabel(s, names) {
    if (s.kind === "play") {
      const t = s.songId && names[s.songId];
      return (t || "Morceau importé") + (s.mode && MODE[s.mode] ? ` · ${MODE[s.mode]}` : "");
    }
    return KIND[s.kind] || "Entraînement";
  }

  async function render() {
    const token = ++renderToken;
    const st = store.stats();
    const names = await titleMap();
    if (token !== renderToken) return;
    const catalogKnown = titles !== null;
    const max = Math.max(10, ...st.week.map(d => d.minutes));
    const empty = st.sessionCount === 0;
    const scored = st.songs.filter(s => s.accuracy > 0 && (!catalogKnown || names[s.id]));

    root.replaceChildren(
      h("h1", { class: "sr-only" }, "Progrès"),
      h("div", { class: "stat-row", style: { marginBottom: "16px" } },
        stat(st.streak, st.streak > 1 ? "jours d'affilée" : "jour d'affilée", "flame"),
        stat(st.weekMinutes, "min cette semaine"),
        stat(st.stars, "étoiles", "star")),
      h("div", { class: "card" }, h("div", { class: "card-inner" },
        h("h2", { class: "eyebrow" }, "7 derniers jours"),
        empty
          ? h("div", { class: "empty" }, h("p", {}, "Votre progression apparaîtra ici dès votre première séance. Dix minutes, trois fois par semaine, font déjà une vraie différence."),
              h("a", { class: "btn small", href: "#jouer", style: { marginTop: "14px" } }, icon("play", 16), "Commencer une séance"))
          : h("div", { class: "week", role: "img", "aria-label": "Minutes de pratique, des sept derniers jours : " + st.week.map(d => `${DAY_NAMES[d.weekday]} ${d.minutes} minute${d.minutes > 1 ? "s" : ""}`).join(", ") },
              st.week.map(d => h("div", { class: "col" + (d.minutes ? "" : " zero"), "aria-hidden": "true" },
                h("span", { class: "v" }, d.minutes ? String(d.minutes) : " "),
                h("div", { class: "bar", style: { height: Math.max(3, (d.minutes / max) * 80) + "px" } }),
                h("small", {}, DAYS[d.weekday])))))),
      h("div", { class: "card" }, h("div", { class: "card-inner" },
        h("h2", { class: "eyebrow" }, "Meilleurs scores"),
        scored.length === 0
          ? h("p", { class: "empty" }, "Jouez un morceau en mode Tempo pour décrocher vos premières étoiles.")
          : h("div", { class: "song-list" }, scored.map(s =>
              h("a", { class: "song-card", href: "#jouer/" + s.id },
                h("span", { class: "meta" }, h("b", {}, names[s.id] || "Morceau importé"), h("small", {}, `${Math.round(s.accuracy)}% · ${s.plays} séance${s.plays > 1 ? "s" : ""} · vitesse ${Math.round((s.speed ?? 1) * 100)}%`)),
                stars(s.stars || 0)))))),
      h("div", { class: "card" }, h("div", { class: "card-inner" },
        h("h2", { class: "eyebrow" }, "Séances récentes"),
        st.recent.length === 0
          ? h("p", { class: "empty" }, "Aucune séance enregistrée pour l'instant.")
          : h("ul", { class: "recent-list", "data-testid": "recent" }, st.recent.slice(0, 10).map(s =>
              h("li", {},
                h("span", { class: "meta" }, h("b", {}, sessionLabel(s, names)), h("small", {}, `${fmtDate(s.ts)} · ${fmtDuration(s.durationSec)}`)),
                s.accuracy != null ? h("span", { class: "acc" }, `${Math.round(s.accuracy)} %`) : null))))),
      h("p", { class: "footer" }, `${st.totalMinutes} min au total · ${st.sessionCount} séance${st.sessionCount > 1 ? "s" : ""}`,
        store.persistFailed ? h("span", {}, " · ⚠ sauvegarde indisponible (navigation privée ?)") : null));
  }

  function stat(value, label, ic) {
    return h("div", { class: "stat" }, h("b", {}, ic ? [String(value), " ", icon(ic, 18)] : String(value)), h("span", {}, label));
  }

  return {
    mount(el) { if (!el.firstChild) el.append(root); render(); },
    unmount() {},
  };
}
