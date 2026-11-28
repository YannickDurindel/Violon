// Progress: streak, practice time this week, and best scores per song.

import { h, icon, stars, toast } from "../core/ui.js";
import { loadCatalog } from "../play/library.js";

const DAYS = ["D", "L", "M", "M", "J", "V", "S"];

export function create(ctx) {
  const { store } = ctx;
  const root = h("div");
  let titles = null;

  async function titleMap() {
    if (titles) return titles;
    try {
      const cat = await loadCatalog({ fetchJson: p => fetch(p).then(r => r.json()) });
      titles = Object.fromEntries(cat.map(e => [e.id, e.title]));
    } catch { titles = {}; }
    return titles;
  }

  async function render() {
    const st = store.stats();
    const names = await titleMap();
    const max = Math.max(10, ...st.week.map(d => d.minutes));
    const empty = st.sessionCount === 0;

    root.replaceChildren(
      h("div", { class: "stat-row", style: { marginBottom: "16px" } },
        stat(st.streak, st.streak > 1 ? "jours d'affilée" : "jour d'affilée", "flame"),
        stat(st.weekMinutes, "min cette semaine"),
        stat(st.stars, "étoiles", "star")),
      h("div", { class: "card" }, h("div", { class: "card-inner" },
        h("p", { class: "eyebrow" }, "7 derniers jours"),
        empty
          ? h("p", { class: "empty" }, "Votre progression apparaîtra ici dès votre première séance. Dix minutes, trois fois par semaine, font déjà une vraie différence.")
          : h("div", { class: "week", role: "img", "aria-label": "Minutes de pratique par jour : " + st.week.map(d => `${DAYS[d.weekday]} ${d.minutes}`).join(", ") },
              st.week.map(d => h("div", { class: "col" + (d.minutes ? "" : " zero") },
                h("span", { class: "v" }, d.minutes ? String(d.minutes) : " "),
                h("div", { class: "bar", style: { height: Math.max(3, (d.minutes / max) * 80) + "px" } }),
                h("small", {}, DAYS[d.weekday])))))),
      h("div", { class: "card" }, h("div", { class: "card-inner" },
        h("p", { class: "eyebrow" }, "Meilleurs scores"),
        st.songs.filter(s => s.accuracy > 0).length === 0
          ? h("p", { class: "empty" }, "Jouez un morceau en mode Tempo pour décrocher vos premières étoiles.")
          : h("div", { class: "song-list" }, st.songs.filter(s => s.accuracy > 0).map(s =>
              h("a", { class: "song-card", href: "#jouer/" + s.id },
                h("span", { class: "meta" }, h("b", {}, names[s.id] || s.id), h("small", {}, `${s.accuracy}% · ${s.plays} séance${s.plays > 1 ? "s" : ""} · vitesse ${Math.round((s.speed ?? 1) * 100)}%`)),
                stars(s.stars || 0)))))),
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
