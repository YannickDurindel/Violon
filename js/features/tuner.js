// Tuner: note, frequency, cents gauge, and the four open strings (tap to hear them).

import { h, icon, centsMeter, fmtHz } from "../core/ui.js";
import { nearestNote, midiToFreq, OPEN_STRINGS, centsBetween } from "../core/music.js";
import { classifyCents } from "../core/detect.js";

const HOLD_MS = 450; // keep the last reading briefly after the sound stops, to avoid flicker

export function create(ctx) {
  const { mic, store, synth } = ctx;
  let running = false, off = null, lastVoiced = 0, refTimer = null, refPlaying = false;

  const noteEl = h("div", { class: "tuner-note", "aria-hidden": "true" }, "–");
  const freqEl = h("div", { class: "tuner-freq", "aria-hidden": "true" }, " ");
  const centsEl = h("div", { class: "tuner-cents", "aria-hidden": "true" }, " ");
  const hint = h("div", { class: "status", style: { minHeight: "1.5em", marginTop: "6px" } }, " ");
  const sr = h("div", { class: "sr-only", role: "status" });
  const meter = centsMeter();
  const status = h("div", { class: "status" }, "Appuyez sur « Démarrer » puis jouez une corde à vide.");
  const btn = h("button", { class: "btn big", type: "button", onclick: () => (running ? stop() : start()) }, icon("mic", 20), "Démarrer");

  const pegs = OPEN_STRINGS.map(s => {
    const b = h("button", { class: "peg", type: "button", "aria-label": `Écouter la corde de ${s.name}`, dataset: { midi: s.midi },
      onclick: () => playReference(s, b) },
      h("span", { class: "name" }, s.name), h("span", { class: "hz" }, Math.round(midiToFreq(s.midi, store.settings.a4)) + " Hz"));
    return b;
  });
  const pegRow = h("div", { class: "tuner-pegs", role: "group", "aria-label": "Cordes à vide" }, pegs);

  const root = h("div", {},
    h("div", { class: "card" }, h("div", { class: "card-inner" },
      h("p", { class: "eyebrow" }, "Accordeur"),
      h("p", { class: "subtitle" }, "Jouez une corde : l'accordeur trouve la note et vous dit s'il faut monter ou descendre."),
      noteEl, freqEl, meter.el, centsEl, hint, sr,
      h("div", { class: "btn-row", style: { marginTop: "14px" } }, btn),
      status,
      pegRow,
      h("p", { class: "small muted center", style: { marginTop: "10px" } }, "Touchez une corde pour entendre la note de référence (le micro se met en pause pendant ce temps)."))));

  async function start() {
    btn.disabled = true;
    const ok = await mic.acquire("tuner");
    btn.disabled = false;
    if (!ok) { status.textContent = mic.error; status.classList.add("error"); return; }
    status.classList.remove("error");
    running = true;
    btn.replaceChildren(icon("stop", 20), "Arrêter"); btn.classList.add("stop");
    status.textContent = "Écoute en cours… jouez une corde.";
    off = mic.subscribe(onFrame);
  }

  function stop() {
    running = false;
    off?.(); off = null;
    mic.release("tuner");
    btn.replaceChildren(icon("mic", 20), "Démarrer"); btn.classList.remove("stop");
    status.textContent = "Accordeur arrêté.";
    clearDisplay();
  }

  function clearDisplay() {
    noteEl.textContent = "–"; noteEl.className = "tuner-note";
    freqEl.textContent = " "; centsEl.textContent = " "; hint.textContent = " ";
    meter.set(null);
    pegs.forEach(p => p.classList.remove("active"));
  }

  function onFrame(f) {
    if (refPlaying) return;
    const now = performance.now();
    if (f.freq == null) {
      if (now - lastVoiced > HOLD_MS) clearDisplay();
      return;
    }
    lastVoiced = now;
    const a4 = store.settings.a4;
    const n = nearestNote(f.freq, a4);
    const cents = Math.round(n.cents);
    noteEl.replaceChildren(n.short, h("span", { class: "octave" }, String(n.octave)));
    freqEl.textContent = fmtHz(f.freq);
    centsEl.textContent = (cents > 0 ? "+" : "") + cents + "¢";
    const state = classifyCents(n.cents, 5, 20);
    noteEl.className = "tuner-note" + (state === "good" ? " in-tune" : state === "near" ? " near-tune" : "");
    meter.set(n.cents, 5, 20);

    // which open string are we closest to (within ~1.2 semitone)?
    let best = null, bestD = Infinity;
    for (const s of OPEN_STRINGS) {
      const d = Math.abs(centsBetween(f.freq, midiToFreq(s.midi, a4)));
      if (d < bestD) { bestD = d; best = s; }
    }
    pegs.forEach(p => p.classList.toggle("active", best && bestD < 120 && Number(p.dataset.midi) === best.midi));
    if (best && bestD < 120) {
      const dir = centsBetween(f.freq, midiToFreq(best.midi, a4));
      hint.textContent = Math.abs(dir) <= 5 ? `Corde de ${best.name} : juste ✓`
        : dir < 0 ? `Corde de ${best.name} : trop bas — montez` : `Corde de ${best.name} : trop haut — descendez`;
      sr.textContent = hint.textContent;
    } else hint.textContent = " ";
  }

  function playReference(s, btnEl) {
    synth.stopAll();
    clearTimeout(refTimer);
    refPlaying = true;
    pegs.forEach(p => p.classList.remove("playing"));
    btnEl.classList.add("playing");
    synth.reference(s.midi, store.settings.a4, 2.2);
    clearDisplay();
    refTimer = setTimeout(() => { refPlaying = false; btnEl.classList.remove("playing"); }, 2500);
  }

  return {
    mount(el) {
      if (!el.firstChild) el.append(root);
      const a4 = store.settings.a4;
      pegs.forEach((p, i) => (p.querySelector(".hz").textContent = Math.round(midiToFreq(OPEN_STRINGS[i].midi, a4)) + " Hz"));
    },
    unmount() { if (running) stop(); synth.stopAll(); refPlaying = false; clearTimeout(refTimer); },
  };
}
