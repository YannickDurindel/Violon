// Home: where to go next, today's streak, and a one-time welcome.

import { h, icon } from "../core/ui.js";

export function create(ctx) {
  const { store } = ctx;
  const root = h("div");

  function render() {
    const st = store.stats();
    const lastSong = st.songs[0]?.id ?? "ode-a-la-joie";
    const first = !store.progress.seenWelcome;
    root.replaceChildren(
      h("div", { class: "hero" },
        h("h1", {}, first ? "Bienvenue" : st.practicedToday ? "Belle séance !" : "Prêt à jouer ?"),
        h("p", {}, first ? "Votre violon, votre micro, un coach de justesse. Tout reste sur votre appareil."
          : st.streak > 0 ? `${st.streak} jour${st.streak > 1 ? "s" : ""} d'affilée — gardez le rythme.` : "Dix minutes aujourd'hui suffisent.")),
      first ? h("div", { class: "notice" }, icon("info"), h("div", {},
        h("b", {}, "Avant de commencer. "),
        "L'application écoute votre violon avec le micro de l'appareil — le son est analysé ici même, jamais envoyé. Placez l'appareil à un mètre environ, dans une pièce calme, et utilisez un casque pour entendre le métronome sans qu'il soit capté.",
        h("div", { style: { marginTop: "8px" } }, h("button", { class: "btn small secondary", type: "button", onclick: () => { store.markWelcomeSeen(); render(); } }, "Compris")))) : null,
      h("div", { class: "tiles" },
        tile("jouer/" + lastSong, "play", "Jouer un morceau", "Les notes défilent : jouez-les en rythme et en justesse", true),
        tile("accordeur", "tuner", "Accordeur", "Accordez vos quatre cordes"),
        tile("entrainement", "train", "Entraînement", "Gammes et exercices de justesse"),
        tile("repertoire", "book", "Répertoire", "Plus de 150 partitions en PDF"),
        tile("progres", "chart", "Progrès", "Votre régularité et vos étoiles")),
      h("div", { class: "stat-row" },
        stat(st.streak, "série en jours"), stat(st.weekMinutes, "min / semaine"), stat(st.stars, "étoiles")),
      h("div", { class: "center", style: { marginTop: "20px" } },
        h("a", { class: "btn ghost small", href: "#jouer/ode-a-la-joie?demo" }, icon("eye", 16), "Essayer sans violon (démo)")));
  }

  const tile = (to, ic, title, sub, primary) =>
    h("a", { class: "tile" + (primary ? " primary" : ""), href: "#" + to }, icon(ic, 26), h("b", {}, title), h("span", {}, sub));
  const stat = (v, l) => h("div", { class: "stat" }, h("b", {}, String(v)), h("span", {}, l));

  return { mount(el) { if (!el.firstChild) el.append(root); render(); }, unmount() {} };
}
