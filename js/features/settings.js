// Settings & about dialog: tuning reference, judging strictness, microphone, data, credits.

import { h, icon, pills, toggle, toast } from "../core/ui.js";
import { TOLERANCES } from "../play/judge.js";
import { CONFIG } from "../config.js";

let dialog = null;

export function openSettings(ctx) {
  const { store } = ctx;
  dialog?.remove();
  const s = store.settings;

  const a4Val = h("span", { class: "val" }, s.a4 + " Hz");
  const a4 = h("input", { type: "range", min: 415, max: 466, step: 1, value: s.a4, "aria-label": "Diapason",
    oninput: () => { a4Val.textContent = a4.value + " Hz"; store.updateSettings({ a4: Number(a4.value) }); } });

  const tolPills = pills({
    label: "Exigence de justesse", value: s.tolerance, onChange: v => store.updateSettings({ tolerance: v }),
    options: Object.values(TOLERANCES).map(t => ({ value: t.id, label: t.label, detail: `±${t.pass}¢` })),
  });

  const latVal = h("span", { class: "val" }, s.latencyMs + " ms");
  const lat = h("input", { type: "range", min: 0, max: 400, step: 10, value: s.latencyMs, "aria-label": "Décalage du micro",
    oninput: () => { latVal.textContent = lat.value + " ms"; store.updateSettings({ latencyMs: Number(lat.value) }); } });

  const gateVal = h("span", { class: "val" }, gateLabel(s.gate));
  const gate = h("input", { type: "range", min: 0.003, max: 0.06, step: 0.001, value: s.gate, "aria-label": "Sensibilité du micro",
    oninput: () => { gateVal.textContent = gateLabel(Number(gate.value)); store.updateSettings({ gate: Number(gate.value) }); } });

  const importInput = h("input", { type: "file", accept: "application/json,.json", hidden: true,
    onchange: async () => {
      const f = importInput.files[0]; if (!f) return;
      try { store.importJson(await f.text()); toast("Sauvegarde importée.", { kind: "success" }); dialog.close(); }
      catch (e) { toast(e.message || "Fichier invalide.", { kind: "error" }); }
      importInput.value = "";
    } });

  dialog = h("dialog", { "aria-labelledby": "settingsTitle" },
    h("div", { class: "dialog-head" }, h("h2", { id: "settingsTitle" }, "Réglages"),
      h("button", { class: "icon-btn", type: "button", "aria-label": "Fermer", onclick: () => dialog.close() }, icon("x"))),
    h("div", { class: "dialog-body" },
      h("h3", {}, "Justesse"),
      h("div", { class: "field" }, h("label", {}, "Diapason (La4)", a4Val), a4,
        h("small", { class: "muted" }, "440 Hz est la norme. Beaucoup d'orchestres baroques accordent plus bas, d'autres plus haut (442).")),
      h("div", { class: "field" }, h("label", {}, "Exigence"), tolPills.el,
        h("small", { class: "muted" }, "Écart maximal pour qu'une note compte comme « juste ». Débutant est plus indulgent.")),
      h("h3", {}, "Microphone"),
      h("div", { class: "field" }, h("label", {}, "Sensibilité", gateVal), gate,
        h("small", { class: "muted" }, "Plus à gauche = capte les sons faibles ; plus à droite = ignore le bruit de la pièce.")),
      h("div", { class: "field" }, h("label", {}, "Décalage du micro", latVal), lat,
        h("small", { class: "muted" }, "Si vos notes sont jugées « en retard » dans Jouer, augmentez. Avec un casque Bluetooth, essayez 250 ms.")),
      h("h3", {}, "Vos données"),
      h("p", {}, "Tout est stocké sur cet appareil. Vous pouvez en faire une copie ou repartir de zéro."),
      h("div", { class: "btn-row", style: { marginTop: "10px" } },
        h("button", { class: "btn secondary small", type: "button", onclick: () => downloadBackup(store) }, icon("download", 16), "Exporter"),
        h("button", { class: "btn secondary small", type: "button", onclick: () => importInput.click() }, icon("upload", 16), "Importer"),
        h("button", { class: "btn ghost small", type: "button", onclick: () => {
          if (confirm("Effacer votre progression et vos réglages ? Cette action est définitive.")) { store.reset(); toast("Données effacées."); dialog.close(); }
        } }, "Tout effacer"), importInput),
      h("h3", {}, "Confidentialité"),
      h("p", {}, "Le son de votre violon est analysé directement dans votre navigateur. Il n'est ni enregistré ni envoyé sur Internet. Aucun compte, aucun suivi."),
      h("h3", {}, "Partitions et licences"),
      h("ul", {},
        h("li", {}, "Partitions classiques : violinsheetmusic.org, Mutopia Project et IMSLP (domaine public). Certaines éditions Mutopia (Martini, Paganini, Pachelbel) sont sous licence CC BY-SA."),
        h("li", {}, "Wikimedia Commons / IMSLP : Bach, Partita n°2."),
        CONFIG.showRestrictedScores ? h("li", {}, "Arrangements de musiques de films et de variété : droits réservés à leurs auteurs, présentés pour un usage personnel.") : null),
      h("h3", {}, "À propos"),
      h("p", {}, `Violon ${ctx.VERSION} · `, h("a", { href: CONFIG.repoUrl, target: "_blank", rel: "noopener" }, "code source"))));

  document.body.append(dialog);
  dialog.addEventListener("close", () => { dialog.remove(); dialog = null; });
  dialog.addEventListener("click", e => { if (e.target === dialog) dialog.close(); });
  dialog.showModal();
}

function gateLabel(v) { return v <= 0.008 ? "très sensible" : v <= 0.02 ? "normale" : "peu sensible"; }

function downloadBackup(store) {
  const blob = new Blob([store.exportJson()], { type: "application/json" });
  const a = h("a", { href: URL.createObjectURL(blob), download: `violon-sauvegarde-${new Date().toISOString().slice(0, 10)}.json` });
  document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
}
