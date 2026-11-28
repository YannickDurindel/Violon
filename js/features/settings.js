// Settings & about dialog: tuning reference, judging strictness, microphone, data, credits.

import { h, icon, pills, toast } from "../core/ui.js";
import { TOLERANCES } from "../play/judge.js";
import { PERSIST_MESSAGE } from "../core/store.js";
import { resumeAudio } from "../core/audio.js";
import { CONFIG } from "../config.js";

const PDF_CACHE = "violon-pdf-v1";
const MIC_TEST_MS = 6000;
const FOCUSABLE = 'a[href], button:not([disabled]), input:not([disabled]):not([hidden]), select, textarea, [tabindex]:not([tabindex="-1"])';

let dialog = null;

export function openSettings(ctx) {
  const { store, mic, synth } = ctx;
  dialog?.close();
  const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  const s = store.settings;
  const cleanups = [];
  let me = null;   // this dialog instance (module-level `dialog` may be replaced by a newer one)

  // ---- tuning reference ----
  let refNote = null;
  async function playReferenceA() {
    try {
      await resumeAudio();
      refNote?.stop();
      refNote = synth.reference(69, store.settings.a4, 1);
    } catch { /* no audio available: the slider still works */ }
  }
  const a4Val = h("span", { class: "val" }, s.a4 + " Hz");
  const a4 = h("input", { type: "range", min: 415, max: 466, step: 1, value: s.a4, "aria-label": "Diapason", id: "setA4",
    oninput: () => { a4Val.textContent = a4.value + " Hz"; store.updateSettings({ a4: Number(a4.value) }); },
    onchange: playReferenceA });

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

  // ---- microphone check ----
  const meterFill = h("span", { class: "mic-meter-fill" });
  const meter = h("div", { class: "mic-meter", role: "meter", "aria-label": "Niveau du micro", "aria-valuemin": "0", "aria-valuemax": "100", "aria-valuenow": "0", hidden: true }, meterFill);
  const micMsg = h("p", { class: "small muted", role: "status", "aria-live": "polite" });
  let micTimer = 0, micTick = 0, micOn = false;
  const micBtn = h("button", { class: "btn secondary small", type: "button", onclick: () => (micOn ? stopMicTest() : startMicTest()) }, icon("mic", 16), "Tester le micro");

  function stopMicTest(msg = "") {
    if (micOn) mic.release("settings");
    micOn = false;
    clearTimeout(micTimer); clearInterval(micTick);
    meter.hidden = true; meterFill.style.width = "0%";
    micBtn.replaceChildren(icon("mic", 16), "Tester le micro");
    micMsg.textContent = msg;
  }
  async function startMicTest() {
    micBtn.disabled = true;
    micMsg.textContent = "Ouverture du micro…";
    const ok = await mic.acquire("settings");
    micBtn.disabled = false;
    if (!ok) { micMsg.textContent = mic.error || "Micro indisponible."; return; }
    if (!me?.open) { mic.release("settings"); return; }
    micOn = true;
    meter.hidden = false;
    micBtn.replaceChildren(icon("stop", 16), "Arrêter");
    micMsg.textContent = "Jouez une note : la barre doit bouger.";
    let peak = 0;
    micTick = setInterval(() => {
      const pct = Math.min(100, Math.round(Math.sqrt(mic.level) * 220));
      peak = Math.max(peak, pct);
      meterFill.style.width = pct + "%";
      meter.setAttribute("aria-valuenow", String(pct));
    }, 60);
    micTimer = setTimeout(() => stopMicTest(peak < 8 ? "Presque aucun signal : rapprochez l'appareil ou augmentez la sensibilité." : "Le micro fonctionne."), MIC_TEST_MS);
  }
  cleanups.push(() => stopMicTest());

  // ---- data ----
  const importInput = h("input", { type: "file", accept: "application/json,.json", hidden: true,
    onchange: async () => {
      const f = importInput.files[0]; if (!f) return;
      try { store.importJson(await f.text()); toast("Sauvegarde importée.", { kind: "success" }); dialog?.close(); }
      catch (e) { toast(e.message || "Fichier invalide.", { kind: "error" }); }
      importInput.value = "";
    } });

  const resetRow = h("div", { class: "btn-row", style: { marginTop: "10px" } });
  function showResetButtons() {
    resetRow.replaceChildren(
      h("button", { class: "btn secondary small", type: "button", onclick: () => downloadBackup(store) }, icon("download", 16), "Exporter"),
      h("button", { class: "btn secondary small", type: "button", onclick: () => importInput.click() }, icon("upload", 16), "Importer"),
      h("button", { class: "btn ghost small", type: "button", id: "resetBtn", onclick: showResetConfirm }, "Tout effacer"), importInput);
  }
  function showResetConfirm() {
    resetRow.replaceChildren(
      h("div", { class: "notice error", role: "alertdialog", "aria-labelledby": "resetQ", style: { width: "100%", marginBottom: 0 } }, icon("info"),
        h("div", {}, h("b", { id: "resetQ" }, "Effacer votre progression et vos réglages ? "), "Cette action est définitive.",
          h("div", { class: "btn-row", style: { marginTop: "10px", justifyContent: "flex-start" } },
            h("button", { class: "btn stop small", type: "button", id: "resetConfirm", onclick: () => { store.reset(); toast("Données effacées."); dialog?.close(); } }, "Oui, tout effacer"),
            h("button", { class: "btn secondary small", type: "button", id: "resetCancel", onclick: () => { showResetButtons(); resetRow.querySelector("#resetBtn")?.focus(); } }, "Annuler")))));
    resetRow.querySelector("#resetCancel")?.focus();
  }
  showResetButtons();

  // ---- offline storage ----
  const storageInfo = h("p", { class: "small muted", "aria-live": "polite" });
  async function refreshStorage() {
    try {
      const est = await navigator.storage?.estimate?.();
      storageInfo.textContent = est?.usage != null ? `Espace utilisé par l'application : ${formatBytes(est.usage)}${est.quota ? ` sur ${formatBytes(est.quota)} disponibles` : ""}.` : "";
    } catch { storageInfo.textContent = ""; }
  }
  const freeBtn = h("button", { class: "btn secondary small", type: "button", id: "freeOffline",
    onclick: async () => {
      try {
        const had = await caches.delete(PDF_CACHE);
        toast(had ? "Partitions hors-ligne supprimées." : "Aucune partition n'était enregistrée hors-ligne.", { kind: "success" });
      } catch { toast("Impossible de vider le cache hors-ligne.", { kind: "error" }); }
      refreshStorage();
    } }, "Libérer l'espace hors-ligne");
  const offlineSupported = "caches" in globalThis;

  dialog = h("dialog", { "aria-labelledby": "settingsTitle" },
    h("div", { class: "dialog-head" }, h("h2", { id: "settingsTitle" }, "Réglages"),
      h("button", { class: "icon-btn", type: "button", "aria-label": "Fermer", onclick: () => dialog?.close() }, icon("x"))),
    h("div", { class: "dialog-body" },
      h("h3", {}, "Justesse"),
      h("div", { class: "field" }, h("label", { for: "setA4" }, "Diapason (La4)", a4Val), a4,
        h("small", { class: "muted" }, "440 Hz est la norme ; relâchez le curseur pour entendre le La. Beaucoup d'orchestres baroques accordent plus bas, d'autres plus haut (442).")),
      h("div", { class: "field" }, h("label", {}, "Exigence"), tolPills.el,
        h("small", { class: "muted" }, "Écart maximal pour qu'une note compte comme « juste ». Débutant est plus indulgent.")),
      h("h3", {}, "Microphone"),
      h("div", { class: "field" }, h("label", {}, "Sensibilité", gateVal), gate,
        h("small", { class: "muted" }, "Plus à gauche = capte les sons faibles ; plus à droite = ignore le bruit de la pièce.")),
      h("div", { class: "field" }, h("label", {}, "Décalage du micro", latVal), lat,
        h("small", { class: "muted" }, "Si vos notes sont jugées « en retard » dans Jouer, augmentez. Avec un casque Bluetooth, essayez 250 ms.")),
      h("div", { class: "field" }, h("div", { class: "btn-row", style: { justifyContent: "flex-start" } }, micBtn), meter, micMsg),
      h("h3", {}, "Vos données"),
      h("p", {}, "Tout est stocké sur cet appareil. Vous pouvez en faire une copie ou repartir de zéro."),
      resetRow,
      offlineSupported ? h("div", { class: "field", style: { marginTop: "14px" } }, storageInfo, h("div", { class: "btn-row", style: { justifyContent: "flex-start" } }, freeBtn),
        h("small", { class: "muted" }, "Supprime les partitions PDF gardées pour une lecture sans connexion ; elles seront retéléchargées à la demande.")) : null,
      h("h3", {}, "Confidentialité"),
      h("p", {}, "Le son de votre violon est analysé directement dans votre navigateur. Il n'est ni enregistré ni envoyé sur Internet. Aucun compte, aucun suivi."),
      h("h3", {}, "Partitions et licences"),
      h("ul", {},
        h("li", {}, "Partitions classiques : violinsheetmusic.org, Mutopia Project et IMSLP (domaine public). Certaines éditions Mutopia (Martini, Paganini, Pachelbel) sont sous licence CC BY-SA."),
        h("li", {}, "Wikimedia Commons / IMSLP : Bach, Partita n°2."),
        CONFIG.showRestrictedScores ? h("li", {}, "Arrangements de musiques de films et de variété : droits réservés à leurs auteurs, présentés pour un usage personnel.") : null),
      h("h3", {}, "Légal"),
      h("ul", { class: "legal-links" },
        ...[["legal/confidentialite.html", "Confidentialité"], ["legal/conditions.html", "Conditions d'utilisation"], ["legal/credits.html", "Crédits et licences"]]
          .map(([href, label]) => h("li", {}, h("a", { href, target: "_blank", rel: "noopener" }, label)))),
      h("h3", {}, "À propos"),
      h("p", {}, `Violon ${ctx.VERSION} · `, h("a", { href: CONFIG.repoUrl, target: "_blank", rel: "noopener" }, "code source"))));

  // Persistence problems: tell the user once.
  cleanups.push(store.subscribe(() => { if (store.consumePersistWarning()) toast(PERSIST_MESSAGE, { kind: "error", ms: 8000 }); }));

  me = dialog;
  document.body.append(me);
  me.addEventListener("close", () => {
    cleanups.forEach(fn => { try { fn(); } catch { /* best effort */ } });
    refNote?.stop();
    me.remove();
    if (dialog === me) { dialog = null; if (opener?.isConnected) opener.focus(); }
  });
  me.addEventListener("click", e => { if (e.target === me) me.close(); });
  // Keep Tab inside the dialog (showModal already makes the page inert; this wraps first <-> last).
  me.addEventListener("keydown", e => {
    if (e.key !== "Tab") return;
    const items = [...me.querySelectorAll(FOCUSABLE)].filter(el => !el.closest("[hidden]") && el.offsetParent !== null);
    if (!items.length) return;
    const first = items[0], last = items[items.length - 1];
    if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
    else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
  });
  me.showModal();
  a4.focus();
  refreshStorage();
}

function gateLabel(v) { return v <= 0.008 ? "très sensible" : v <= 0.02 ? "normale" : "peu sensible"; }

function formatBytes(n) {
  if (n >= 1e9) return (n / 1e9).toFixed(1).replace(".", ",") + " Go";
  if (n >= 1e6) return Math.round(n / 1e6) + " Mo";
  return Math.max(1, Math.round(n / 1e3)) + " Ko";
}

function downloadBackup(store) {
  const blob = new Blob([store.exportJson()], { type: "application/json" });
  const a = h("a", { href: URL.createObjectURL(blob), download: `violon-sauvegarde-${new Date().toISOString().slice(0, 10)}.json` });
  document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
}
