// Home: where to go next, today's streak, and a one-time welcome.

import { h, icon } from "../core/ui.js";
import { PERSIST_MESSAGE } from "../core/store.js";
import { loadCatalog } from "../play/library.js";
import { listable } from "./repertoire.js";

const DEFAULT_SONG = "ode-a-la-joie";
const getJson = p => fetch(p).then(r => { if (!r.ok) throw new Error(r.status); return r.json(); });

export function create(ctx) {
  const { store } = ctx;
  const root = h("div");
  let pieceCount = null;        // computed from data/pieces.json
  let catalog = null;           // id -> title, to validate the "last song" shortcut
  let dataPromise = null;

  function loadData() {
    dataPromise ??= Promise.all([
      getJson("data/pieces.json").then(list => { pieceCount = list.filter(listable).length; }).catch(() => {}),
      loadCatalog({ fetchJson: getJson }).then(cat => { catalog = new Map(cat.map(e => [e.id, e.title])); }).catch(() => {}),
    ]).then(() => { if (pieceCount == null || !catalog) dataPromise = null; render(); });
    return dataPromise;
  }

  store.subscribe(() => { if (!root.closest("[hidden]") && root.isConnected) render(); if (store.consumePersistWarning()) ctx.toast(PERSIST_MESSAGE, { kind: "error", ms: 8000 }); });

  function dismissWelcome() { store.markWelcomeSeen(); render(); root.querySelector(".tile.primary")?.focus(); }

  function render() {
    const st = store.stats();
    const last = st.songs.find(s => catalog?.has(s.id));          // an imported song may no longer exist
    const lastSong = last?.id ?? DEFAULT_SONG;
    const first = !store.progress.seenWelcome;
    const repSub = pieceCount ? `${pieceCount} partitions en PDF` : "Partitions en PDF";

    root.replaceChildren(
      h("div", { class: "hero" },
        h("h1", {}, first ? "Bienvenue" : st.practicedToday ? "Belle séance !" : "Prêt à jouer ?"),
        h("p", {}, first ? "Votre violon, votre micro, un coach de justesse. Tout reste sur votre appareil."
          : st.streak > 0 ? `${st.streak} jour${st.streak > 1 ? "s" : ""} d'affilée — gardez le rythme.` : "Dix minutes aujourd'hui suffisent.")),
      first ? welcome() : null,
      h("div", { class: "tiles" },
        tile("jouer/" + lastSong, "play", last ? "Reprendre un morceau" : "Jouer un morceau",
          last ? `Dernier : ${catalog.get(last.id)}` : "Les notes défilent : jouez-les en rythme et en justesse", true),
        tile("accordeur", "tuner", "Accordeur", "Accordez vos quatre cordes"),
        tile("entrainement", "train", "Entraînement", "Gammes et exercices de justesse"),
        tile("repertoire", "book", "Répertoire", repSub),
        tile("progres", "chart", "Progrès", "Votre régularité et vos étoiles")),
      h("div", { class: "stat-row" },
        stat(st.streak, "série en jours"), stat(st.weekMinutes, "min / semaine"), stat(st.stars, "étoiles")),
      h("div", { class: "center", style: { marginTop: "20px" } },
        h("a", { class: "btn ghost small", href: "#jouer/ode-a-la-joie?demo" }, icon("eye", 16), "Essayer sans violon (démo)")),
      h("p", { class: "footer", "data-testid": "legal-footer" },
        ...[["legal/confidentialite.html", "Confidentialité"], ["legal/conditions.html", "Conditions"], ["legal/credits.html", "Crédits et licences"]]
          .flatMap(([href, label], i) => [i ? " · " : null, h("a", { href, target: "_blank", rel: "noopener" }, label)])));
  }

  function welcome() {
    return h("section", { class: "welcome card", "aria-labelledby": "welcomeTitle", "data-testid": "welcome" }, h("div", { class: "card-inner" },
      h("p", { class: "eyebrow", id: "welcomeTitle" }, "Avant de commencer"),
      h("ol", { class: "welcome-steps" },
        h("li", {}, h("b", {}, "Un micro suffit. "), "Le son de votre violon est analysé ici même, dans votre navigateur : il n'est jamais enregistré ni envoyé."),
        h("li", {}, h("b", {}, "Installez-vous. "), "Placez l'appareil à un mètre environ, dans une pièce calme."),
        h("li", {}, h("b", {}, "Utilisez un casque. "), "Le métronome ne sera pas capté par le micro.")),
      h("div", { class: "btn-row" },
        h("a", { class: "btn small", href: "#accordeur", onclick: () => store.markWelcomeSeen() }, icon("tuner", 16), "Accorder mon violon"),
        h("a", { class: "btn secondary small", href: "#jouer/ode-a-la-joie?demo", onclick: () => store.markWelcomeSeen() }, icon("eye", 16), "Voir la démo"),
        h("button", { class: "btn ghost small", type: "button", onclick: dismissWelcome }, "Compris"))));
  }

  const tile = (to, ic, title, sub, primary) =>
    h("a", { class: "tile" + (primary ? " primary" : ""), href: "#" + to }, icon(ic, 26), h("b", {}, title), h("span", {}, sub));
  const stat = (v, l) => h("div", { class: "stat" }, h("b", {}, String(v)), h("span", {}, l));

  return { mount(el) { if (!el.firstChild) el.append(root); render(); loadData(); }, unmount() {} };
}
