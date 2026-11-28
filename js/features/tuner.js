// Tuner: note, frequency, cents gauge, and the four open strings (tap to hear them).

import { h, icon, centsMeter, fmtHz } from "../core/ui.js";
import { nearestNote, midiToFreq, OPEN_STRINGS, centsBetween } from "../core/music.js";
import { classifyCents } from "../core/detect.js";

const HOLD_MS = 450; // keep the last reading briefly after the sound stops, to avoid flicker

export function create(ctx) {
  const { mic, store, synth } = ctx;
  let running = false, off = null, offStatus = null, offStore = null, lastVoiced = 0, refTimer = null, refPlaying = false;
  let run = 0;            // bumped on every stop/unmount: a start() that finishes late sees it changed and backs out
  let lastAnnounce = 0, lastAnnounceText = "";

  const noteEl = h("div", { class: "tuner-note", "aria-hidden": "true" }, "–");
  const freqEl = h("div", { class: "tuner-freq", "aria-hidden": "true" }, " ");
  const centsEl = h("div", { class: "tuner-cents", "aria-hidden": "true" }, " ");
  const hint = h("div", { class: "status", style: { minHeight: "1.5em", marginTop: "6px" } }, " ");
  const sr = h("div", { class: "sr-only", role: "status", "aria-live": "polite" });
  const meter = centsMeter();
  const status = h("div", { class: "status" }, "Appuyez sur « Démarrer » puis jouez une corde à vide.");
  const btn = h("button", { class: "btn big", type: "button", onclick: () => (running ? stop() : start()) }, icon("mic", 20), "Démarrer");

  const pegs = OPEN_STRINGS.map(s => {
    const b = h("button", { class: "peg", type: "button", "aria-label": `${s.name} ${Math.round(midiToFreq(s.midi, store.settings.a4))} Hz, écouter la corde`, dataset: { midi: s.midi },
      onclick: () => playReference(s, b) },
      h("span", { class: "name" }, s.name), h("span", { class: "hz" }, Math.round(midiToFreq(s.midi, store.settings.a4)) + " Hz"));
    return b;
  });
  const pegRow = h("div", { class: "tuner-pegs", role: "group", "aria-label": "Cordes à vide" }, pegs);

  const root = h("div", {},
    h("div", { class: "card" }, h("div", { class: "card-inner" },
      h("h1", { class: "eyebrow" }, "Accordeur"),
      h("p", { class: "subtitle" }, "Jouez une corde : l'accordeur trouve la note et vous dit s'il faut monter ou descendre."),
      noteEl, freqEl, meter.el, centsEl, hint, sr,
      h("div", { class: "btn-row", style: { marginTop: "14px" } }, btn),
      status,
      pegRow,
      h("p", { class: "small muted center", style: { marginTop: "10px" } }, "Touchez une corde pour entendre la note de référence (le micro se met en pause pendant ce temps)."))));

  /** Calm screen-reader announcement: only on change, and at most every ~1.5 s. */
  function announce(text, force = false) {
    const now = performance.now();
    if (!text || text === lastAnnounceText) return;
    if (!force && now - lastAnnounce < 1500) return;
    lastAnnounce = now; lastAnnounceText = text;
    sr.textContent = text;
  }

  async function start() {
    if (running || btn.disabled) return;
    const my = ++run;
    btn.disabled = true;
    const ok = await mic.acquire("tuner");
    if (my !== run) { if (ok) mic.release("tuner"); return; }   // left the screen (or stopped) while the permission prompt was open
    btn.disabled = false;
    if (!ok) { status.textContent = mic.error || "Impossible d'accéder au micro."; status.classList.add("error"); return; }
    status.classList.remove("error");
    running = true;
    btn.replaceChildren(icon("stop", 20), "Arrêter"); btn.classList.add("stop");
    status.textContent = "Écoute en cours… jouez une corde.";
    off = mic.subscribe(onFrame);
    offStatus?.();
    offStatus = mic.onStatus?.((st, err) => {
      if (running && (st === "error" || st === "lost")) stop(err || "Le micro a été déconnecté.", true);
    }) ?? null;
  }

  function stop(message = "Accordeur arrêté.", isError = false) {
    run++;
    const was = running;
    running = false;
    off?.(); off = null;
    offStatus?.(); offStatus = null;
    mic.release("tuner");
    btn.disabled = false;
    btn.replaceChildren(icon("mic", 20), "Démarrer"); btn.classList.remove("stop");
    status.textContent = message;
    status.classList.toggle("error", isError);
    if (was) announce(message, true);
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

  function refreshPegs() {
    const a4 = store.settings.a4;
    pegs.forEach((p, i) => {
      const hz = Math.round(midiToFreq(OPEN_STRINGS[i].midi, a4)) + " Hz";
      p.querySelector(".hz").textContent = hz;
      p.setAttribute("aria-label", `${OPEN_STRINGS[i].name} ${hz}, écouter la corde`);
    });
  }

  function playReference(s, btnEl) {
    synth.stopAll();
    clearTimeout(refTimer);
    refPlaying = true;
    pegs.forEach(p => p.classList.remove("playing"));
    btnEl.classList.add("playing");
    synth.reference(s.midi, store.settings.a4, 2.2);
    clearDisplay();
    announce(`Note de référence : corde de ${s.name}`, true);
    refTimer = setTimeout(() => { refPlaying = false; btnEl.classList.remove("playing"); }, 2500);
  }

  return {
    mount(el) {
      if (!el.firstChild) el.append(root);
      refreshPegs();
      offStore?.(); offStore = store.subscribe?.(refreshPegs) ?? null;
    },
    unmount() {
      run++;                                   // cancels a pending start()
      if (running) stop(); else btn.disabled = false;
      offStore?.(); offStore = null;
      synth.stopAll(); refPlaying = false; clearTimeout(refTimer);
      pegs.forEach(p => p.classList.remove("playing"));
    },
  };
}
