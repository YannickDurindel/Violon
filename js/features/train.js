// Training: "Gammes" (a scale, in order) and "Exercices" (random notes of the same
// fingerboard positions). One engine, two configurations — the old code had two
// near-identical copies.

import { h, icon, pills, toggle, centsMeter, fmtCents, fmtHz, clamp } from "../core/ui.js";
import {
  SCALE_PROGRAMS, buildScale, withRoundTrip, midiToFreq, midiToName, nearestNote, centsBetween, fingerLabel,
} from "../core/music.js";
import { StableNoteDetector, captureMedian, classifyCents, computeStats } from "../core/detect.js";
import { TOLERANCES } from "../play/judge.js";

const STRINGS = ["Sol", "Ré", "La", "Mi"];
const FINGERS = [0, 1, 2, 3, 4];
const CAPTURE = { ignoreMs: 200, durationMs: 1100 };

class Trainer {
  /** @param {'scales'|'exercises'} kind */
  constructor(ctx, kind) {
    this.ctx = ctx; this.kind = kind; this.owner = "train-" + kind;
    this.scalesMode = kind === "scales";
    this.sharps = 0; this.mode = "step"; this.roundTrip = false; this.loop = false;
    this.running = false; this.off = null; this.offStatus = null;
    this.token = 0;   // bumped on every stop: a start() finishing late sees it changed and backs out
    this.entries = []; this.allEntries = []; this.lapCount = 0; this.idx = 0; this.startedAt = 0;
    this.capture = null;
    this.detector = new StableNoteDetector();
    this.build();
    this.resetView();
  }

  get tol() { return TOLERANCES[this.ctx.store.settings.tolerance] ?? TOLERANCES.standard; }
  get a4() { return this.ctx.store.settings.a4; }

  buildSequence() {
    const base = buildScale(this.sharps);
    return this.scalesMode && this.roundTrip ? withRoundTrip(base) : base;
  }

  // ---------- UI ----------
  build() {
    this.programPills = pills({ label: "Programme", value: 0, onChange: v => { this.sharps = v; this.resetView(); },
      options: SCALE_PROGRAMS.map(p => ({ value: p.sharps, label: p.label, detail: p.detail })) });
    this.modePills = pills({ label: "Mode d'écoute", value: "step", onChange: v => { this.mode = v; this.resetView(); },
      options: [{ value: "step", label: "Note par note", detail: "vous capturez chaque note" },
                { value: "continuous", label: "Écoute continue", detail: "détection automatique" }] });
    if (this.scalesMode) {
      this.rtToggle = toggle({ label: "Aller-retour", hint: "monter, puis redescendre", onChange: v => { this.roundTrip = v; this.resetView(); } });
      this.loopToggle = toggle({ label: "Boucle infinie", hint: "jusqu'à l'arrêt", onChange: v => { this.loop = v; this.resetView(); } });
    }
    this.dots = h("div", { class: "dot-strip", "aria-hidden": "true" });
    this.grid = h("div", { class: "fingerboard-grid", style: { marginBottom: "14px" } });
    this.caption = h("div", { class: "target-caption", "aria-live": "polite" }, " ");
    this.noteEl = h("div", { class: "note-display", "aria-hidden": "true" }, "–");
    this.live = h("div", { class: "live-readout" }, " ");
    this.meter = centsMeter();
    this.startBtn = h("button", { class: "btn big", type: "button", onclick: () => this.onStartStop() }, icon("mic", 20), "Démarrer");
    this.captureBtn = h("button", { class: "btn secondary", type: "button", hidden: true, onclick: () => this.beginCapture() }, "Capturer la note");
    this.status = h("div", { class: "status", role: "status", "aria-live": "polite" }, "Choisissez un programme et un mode, puis démarrez.");
    this.results = h("div", { class: "results", hidden: true });

    this.el = h("div", { class: "card" }, h("div", { class: "card-inner" },
      h("p", { class: "eyebrow" }, this.scalesMode ? "Gammes" : "Exercices"),
      h("p", { class: "subtitle" }, this.scalesMode
        ? "4 cordes, à vide + 3 doigts (4 doigts sur le Mi, jusqu'au Si) — un dièse de plus à chaque niveau"
        : "Notes dans un ordre aléatoire, sans indication d'octave — la grille indique la corde et le doigt"),
      h("fieldset", {}, h("legend", {}, "Programme"), this.programPills.el),
      h("fieldset", {}, h("legend", {}, "Mode d'écoute"), this.modePills.el),
      this.scalesMode ? h("fieldset", {}, h("legend", {}, "Options"), this.rtToggle.el, this.loopToggle.el) : null,
      h("hr", { class: "divider" }),
      this.scalesMode ? this.dots : this.grid,
      this.caption, this.noteEl, this.live, this.meter.el,
      h("div", { class: "btn-row", style: { marginTop: "6px" } }, this.startBtn, this.captureBtn),
      this.status, this.results));
  }

  lock(locked) {
    this.programPills.setDisabled(locked); this.modePills.setDisabled(locked);
    this.rtToggle?.setDisabled(locked); this.loopToggle?.setDisabled(locked);
  }

  resetView() {
    this.seq = this.buildSequence();
    this.idx = this.scalesMode ? 0 : null;
    this.entries = []; this.allEntries = []; this.lapCount = 0;
    this.noteEl.textContent = "–"; this.noteEl.className = "note-display";
    this.live.textContent = " "; this.caption.textContent = " ";
    this.meter.set(null);
    this.results.hidden = true;
    this.grid.replaceChildren();
    this.renderDots();
  }

  renderDots() {
    if (!this.scalesMode) return;
    this.dots.replaceChildren(...this.seq.midi.map((_, i) =>
      h("span", { class: "dot" + (i < this.entries.length ? (this.entries[i].pass ? " pass" : " fail") : i === this.idx && this.running ? " current" : "") })));
  }

  renderTarget() {
    if (this.idx == null || this.idx >= this.seq.midi.length) return;
    const { name, octave } = midiToName(this.seq.midi[this.idx]);
    const where = `corde de ${this.seq.string[this.idx]} · ${fingerLabel(this.seq.finger[this.idx])}`;
    const spoken = name.replace("#", "♯");
    if (this.scalesMode) {
      this.noteEl.replaceChildren(spoken, h("span", { class: "octave" }, String(octave)));
      this.caption.textContent = `À jouer : ${spoken}${octave} · note ${this.idx + 1} sur ${this.seq.midi.length} · ${where}`;
    } else {
      this.noteEl.textContent = spoken;
      this.caption.textContent = `À jouer : ${spoken} · note n°${this.entries.length + 1} · ${where}`;
      this.renderGrid();
    }
    this.noteEl.className = "note-display";
  }

  renderGrid() {
    const sc = this.seq, tS = sc.string[this.idx], tF = sc.finger[this.idx];
    const pos = {}; sc.string.forEach((s, i) => (pos[s + "|" + sc.finger[i]] = sc.midi[i]));
    this.grid.replaceChildren(h("table", { class: "fingerboard", "aria-hidden": "true" },
      h("thead", {}, h("tr", {}, h("th"), FINGERS.map(f => h("th", {}, String(f))))),
      h("tbody", {}, STRINGS.map(str => h("tr", {}, h("th", {}, str), FINGERS.map(f => {
        const m = pos[str + "|" + f];
        if (m == null) return h("td", { class: "na" }, "–");
        return h("td", { class: str === tS && f === tF ? "target" : "" }, midiToName(m).short);
      }))))));
  }

  // ---------- run control ----------
  onStartStop() {
    if (!this.running) this.start();
    else if (this.scalesMode && this.loop) this.finish("Boucle arrêtée.");
    else this.finish(this.scalesMode ? "Arrêté." : "Exercice arrêté.");
  }

  async start() {
    if (this.running || this.startBtn.disabled) return;
    const my = ++this.token;
    this.startBtn.disabled = true;
    const ok = await this.ctx.mic.acquire(this.owner);
    if (my !== this.token) { if (ok) this.ctx.mic.release(this.owner); return; }   // screen left / tab switched while the prompt was open
    this.startBtn.disabled = false;
    if (!ok) { this.status.textContent = this.ctx.mic.error || "Impossible d'accéder au micro."; this.status.classList.add("error"); return; }
    this.status.classList.remove("error");
    this.running = true; this.startedAt = performance.now();
    this.resetView();
    if (!this.scalesMode) this.pickNextRandom();
    this.renderTarget(); this.renderDots();
    this.startBtn.replaceChildren(icon("stop", 20), "Arrêter"); this.startBtn.classList.add("stop");
    this.lock(true);
    this.detector = new StableNoteDetector({ advanceCents: this.tol.near });
    if (this.mode === "step") {
      this.captureBtn.hidden = false; this.captureBtn.disabled = false;
      this.status.textContent = "Jouez la note affichée, puis cliquez sur « Capturer la note ».";
    } else {
      this.captureBtn.hidden = true;
      this.status.textContent = this.scalesMode
        ? "Écoute en cours… jouez la gamme note par note, à votre rythme."
        : "Écoute en cours… jouez la note affichée, à votre rythme.";
    }
    this.off = this.ctx.mic.subscribe(f => this.onFrame(f));
    this.offStatus = this.ctx.mic.onStatus?.((st, err) => {
      if (this.running && (st === "error" || st === "lost")) this.finish(err || "Le micro a été déconnecté.", true);
    }) ?? null;
  }

  pickNextRandom() {
    const n = this.seq.midi.length;
    let next = Math.floor(Math.random() * n);
    if (n > 1) while (next === this.idx) next = Math.floor(Math.random() * n);
    this.idx = next;
  }

  finish(message, isError = false) {
    if (!this.running) return;
    this.token++;
    this.running = false; this.capture = null;
    this.off?.(); this.off = null;
    this.offStatus?.(); this.offStatus = null;
    this.ctx.mic.release(this.owner);
    this.startBtn.replaceChildren(icon("mic", 20), "Démarrer"); this.startBtn.classList.remove("stop");
    this.captureBtn.hidden = true;
    this.lock(false);

    const all = this.allEntries.concat(this.entries);
    const stats = computeStats(all);
    const parts = [];
    if (stats.total === 0) parts.push(h("div", { class: "score-line" }, "Aucune note jouée."));
    else {
      parts.push(h("div", { class: "score-line" }, `${stats.passCount} / ${stats.total} notes justes`));
      const extra = [`${stats.pct}% de précision`, `seuil : ±${this.tol.pass}¢`, `écart moyen ${stats.avgAbsCents.toFixed(0)}¢`];
      if (this.scalesMode && this.loop && this.lapCount) extra.push(`${this.lapCount} gamme(s) complète(s)`);
      parts.push(h("div", { class: "score-sub" }, extra.join(" · ")));
      parts.push(this.resultsTable(all));
    }
    parts.push(h("div", { class: "btn-row" }, h("button", { class: "btn secondary", type: "button", onclick: () => { this.resetView(); this.status.textContent = "Prêt à recommencer."; } }, "Recommencer")));
    this.results.replaceChildren(...parts);
    this.results.hidden = false;
    this.status.textContent = message;
    this.status.classList.toggle("error", isError);
    this.caption.textContent = " "; this.noteEl.textContent = "–"; this.noteEl.className = "note-display";
    this.live.textContent = " "; this.meter.set(null); this.grid.replaceChildren();
    this.renderDots();

    if (stats.total > 0) this.ctx.store.recordSession({ kind: this.kind, durationSec: (performance.now() - this.startedAt) / 1000, accuracy: stats.pct, notes: stats.total });
  }

  stopSilently() {
    this.token++;                                   // also cancels a pending start()
    if (this.running) this.finish("Arrêté.");
    else this.startBtn.disabled = false;
  }

  resultsTable(list) {
    return h("div", { class: "table-wrap" }, h("table", {},
      h("thead", {}, h("tr", {}, ["#", "Corde", "Cible", "Joué", "Écart", "Résultat"].map(t => h("th", {}, t)))),
      h("tbody", {}, list.map((e, i) => h("tr", { class: e.pass ? "" : "fail" },
        h("td", {}, String(i + 1)), h("td", {}, e.string), h("td", {}, e.targetName), h("td", {}, e.playedName),
        h("td", {}, fmtCents(e.cents)), h("td", {}, h("span", { class: "chip " + (e.pass ? "pass" : "fail") }, e.pass ? "juste" : "faux")))))));
  }

  // ---------- frames ----------
  get targetFreq() { return midiToFreq(this.seq.midi[this.idx], this.a4); }

  liveFeedback(freq) {
    if (freq == null || this.idx == null || this.idx >= this.seq.midi.length) { this.live.textContent = " "; this.meter.set(null); return; }
    const cents = centsBetween(freq, this.targetFreq);
    const cls = classifyCents(cents, this.tol.pass, this.tol.near);
    this.live.replaceChildren(fmtHz(freq), " · ", h("span", { class: "cents " + cls }, fmtCents(cents)));
    this.meter.set(cents, this.tol.pass, this.tol.near);
  }

  onFrame(f) {
    if (!this.running || this.idx == null || this.idx >= this.seq.midi.length) return;
    this.liveFeedback(f.freq);
    if (this.mode === "continuous") {
      const mean = this.detector.push(f.freq, this.targetFreq);
      if (mean != null) this.record(mean);
      return;
    }
    if (!this.capture) return;
    const elapsed = f.t * 1000 - this.capture.start;
    if (f.freq != null && elapsed >= CAPTURE.ignoreMs) this.capture.readings.push(f.freq);
    if (elapsed >= CAPTURE.durationMs) this.endCapture();
  }

  beginCapture() {
    if (!this.running) return;
    this.captureBtn.disabled = true;
    this.status.textContent = "Écoute…";
    this.capture = { readings: [], start: performance.now() };
  }

  endCapture() {
    const median = captureMedian(this.capture.readings);
    this.capture = null;
    if (median == null) {
      this.status.textContent = "Aucun son net détecté, réessayez.";
      this.live.textContent = " "; this.meter.set(null);
      this.captureBtn.disabled = false;
      return;
    }
    this.record(median);
    if (this.running) {
      this.status.textContent = "Jouez la note affichée, puis cliquez sur « Capturer la note ».";
      this.captureBtn.disabled = false;
    }
  }

  record(freq) {
    const midi = this.seq.midi[this.idx];
    const cents = centsBetween(freq, midiToFreq(midi, this.a4));
    const entry = {
      string: this.seq.string[this.idx], finger: this.seq.finger[this.idx],
      targetName: midiToName(midi).display, playedName: nearestNote(freq, this.a4).display,
      cents, pass: Math.abs(cents) <= this.tol.pass,
    };
    this.entries.push(entry);
    this.noteEl.className = "note-display " + (entry.pass ? "in-tune" : "near-tune");

    if (!this.scalesMode) { this.pickNextRandom(); this.renderTarget(); return; }
    this.idx++;
    this.renderDots();
    if (this.idx >= this.seq.midi.length) {
      if (this.loop) {
        this.lapCount++;
        this.allEntries = this.allEntries.concat(this.entries);
        this.entries = []; this.idx = 0;
        this.renderDots(); this.renderTarget();
        this.status.textContent = `Gamme n°${this.lapCount} terminée — ça continue, cliquez sur « Arrêter » quand vous voulez.`;
      } else this.finish("Gamme terminée.");
    } else this.renderTarget();
  }
}

export function create(ctx) {
  const trainers = { gammes: new Trainer(ctx, "scales"), exercices: new Trainer(ctx, "exercises") };
  let tab = "gammes";
  const holder = h("div");
  const seg = pills({ label: "Type d'entraînement", value: tab, className: "tabs-seg",
    options: [{ value: "gammes", label: "Gammes" }, { value: "exercices", label: "Exercices" }],
    onChange: v => select(v, true) });

  function select(v, userAction) {
    if (v !== tab) trainers[tab].stopSilently();
    tab = v; seg.set(v);
    holder.replaceChildren(trainers[v].el);
    if (userAction && location.hash !== "#entrainement/" + v) history.replaceState(null, "", "#entrainement/" + v);
  }

  // Arrow keys move between the two tabs (radiogroup behaviour).
  seg.el.addEventListener("keydown", e => {
    const dir = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[e.key];
    if (!dir) return;
    e.preventDefault();
    const order = ["gammes", "exercices"];
    const next = order[(order.indexOf(tab) + dir + order.length) % order.length];
    select(next, true);
    seg.el.querySelector(`[data-value="${next}"]`)?.focus();
  });

  const root = h("div", {}, h("div", { class: "train-tabs" }, seg.el), holder);

  return {
    mount(el, route) {
      if (!el.firstChild) el.append(root);
      const arg = route?.arg;
      select(arg === "exercices" || arg === "gammes" ? arg : tab, false);   // no argument: keep the tab we were on
    },
    unmount() { Object.values(trainers).forEach(t => t.stopSilently()); },
  };
}
