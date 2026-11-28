// Scrolling-score player built from the user's own PDFs ("strips": one cropped violin staff per
// system, produced by tools/strips). The strips are laid out left to right as ONE long line of
// music that scrolls right-to-left at constant speed under a fixed reading line. Nothing is judged.
//
// Pure helpers (exported, unit-tested in tests/strips.test.js):
//   barDurationSec, pxPerSecond, barsPerMinute, validateManifest, buildLayout, barIndexAt, xOfBar, stripIndexAt
// Component:
//   const p = new StripPlayer({ synth, mic, onState });  p.mount(el); await p.load(manifest, { title, timeSig });
//   p.start() / pause() / resume() / stop() / destroy();  p.on("state"|"bar"|"end", fn)

import { h, icon, announce } from "../core/ui.js";
import { resumeAudio, getAudioContext } from "../core/audio.js";
import { freqToMidi, centsFromMidi, midiToName } from "../core/music.js";

export const TIME_SIGS = [
  { id: "2/4", beats: 2 }, { id: "3/4", beats: 3 }, { id: "4/4", beats: 4 },
  { id: "6/8", beats: 2 },              // counted in two dotted-quarter beats
];
export const DEFAULT_BPM = 80;
export const BPM_MIN = 30, BPM_MAX = 200;
export const READ_LINE = 0.25;           // reading line at 25 % of the width
export const PRELOAD_AHEAD = 2;

/** Time signature suggested by a piece title (default 4/4). */
export function guessTimeSig(title = "") {
  const t = String(title).normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
  const m = t.match(/\b(2\/4|3\/4|4\/4|6\/8)\b/);
  if (m) return m[1];
  if (/valse|waltz|menuet|minuet|mazurka|polonaise|sarabande/.test(t)) return "3/4";
  if (/barcarolle|siciliana|siciliano|gigue|jig|tarantella/.test(t)) return "6/8";
  return "4/4";
}
export const beatsOfSig = sig => TIME_SIGS.find(t => t.id === sig)?.beats ?? 4;
/** Seconds one bar lasts. */
export const barDurationSec = (bpm, beatsPerBar) => (beatsPerBar * 60) / bpm;
/** Scroll speed in image px per second so that one bar (barWidthPx wide) lasts one bar duration. */
export const pxPerSecond = (barWidthPx, beatsPerBar, bpm) => barWidthPx / barDurationSec(bpm, beatsPerBar);
export const barsPerMinute = (bpm, beatsPerBar) => bpm / beatsPerBar;
const median = a => { const s = [...a].sort((x, y) => x - y); return s.length ? (s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2) : 0; };

/** Is this a usable strips manifest (data/strips/<id>.json)? */
export function validateManifest(m) {
  const errors = [];
  if (!m || typeof m !== "object") return { ok: false, errors: ["manifeste absent"] };
  if (m.status !== "ok" && m.status !== "needs-review") errors.push(`statut « ${m.status} » non jouable`);
  if (!Array.isArray(m.systems) || !m.systems.length) errors.push("aucune bande");
  else m.systems.forEach((s, i) => {
    if (typeof s.img !== "string" || !s.img) errors.push(`bande ${i + 1} : image manquante`);
    if (!(s.width > 0) || !(s.height > 0)) errors.push(`bande ${i + 1} : dimensions invalides`);
    if (!(s.staffHeight > 0) || !(s.staffTop >= 0)) errors.push(`bande ${i + 1} : portée invalide`);
    if (!Array.isArray(s.bars)) errors.push(`bande ${i + 1} : mesures manquantes`);
  });
  return { ok: !errors.length, errors };
}

/**
 * Lay the strips out as one continuous line (coordinates in image px).
 * edges[i] = x where bar i starts; the last edge is the end of the music; barWidth = median bar width.
 */
export function buildLayout(systems) {
  let x = 0;
  const strips = [], edges = [];
  systems.forEach((s, k) => {
    const d = s.staffHeight / 4;
    const startX = x + (s.staffStart ?? 0);
    const bars = (s.bars ?? []).map(b => x + b).filter(b => b > startX);
    const end = x + s.width;
    const last = bars[bars.length - 1];
    if (last === undefined || last < end - 1.5 * d) bars.push(end);
    const first = Math.min(startX + 7 * d, bars[0] - d);   // just after clef / key signature
    if (k === 0) edges.push(Math.max(startX, first));
    edges.push(...bars);
    strips.push({ x, width: s.width, height: s.height, staffTop: s.staffTop, staffHeight: s.staffHeight, d, bars, first: Math.max(x, first), img: s.img });
    x = end;
  });
  const widths = [];
  for (let i = 1; i < edges.length; i++) if (edges[i] - edges[i - 1] > 4) widths.push(edges[i] - edges[i - 1]);
  return { strips, edges, totalWidth: x, barWidth: median(widths) || (x / Math.max(1, edges.length - 1)), barCount: Math.max(0, edges.length - 1) };
}

/** Index (0-based) of the bar containing x, clamped to the music. */
export function barIndexAt(edges, x) {
  const n = edges.length - 1;
  if (n < 1) return 0;
  if (x < edges[0]) return 0;
  let lo = 0, hi = n - 1;
  while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (edges[mid] <= x) lo = mid; else hi = mid - 1; }
  return lo;
}
export const xOfBar = (edges, i) => edges[Math.max(0, Math.min(edges.length - 1, i))];
export function stripIndexAt(strips, x) {
  let k = 0;
  for (let i = 0; i < strips.length; i++) if (strips[i].x <= x) k = i;
  return k;
}

const reduceMotion = () => !!globalThis.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
const clampN = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

export class StripPlayer {
  constructor({ synth = null, mic = null, onState = null, storage = null } = {}) {
    this.synth = synth; this.mic = mic;
    this.listeners = { state: new Set(), bar: new Set(), end: new Set() };
    if (onState) this.on("state", onState);
    this.state = "idle";
    this.bpm = DEFAULT_BPM; this.sig = "4/4"; this.metronome = false; this.zoom = 1; this.showPitch = false;
    this.layout = null; this.manifest = null; this.title = ""; this.pos = 0; this.startPos = 0; this.clock = 0;
    this.nextBeat = 0; this.last = 0; this.raf = 0; this.bar = 0; this.scale = 1; this.imgs = []; this.offMic = null; this.micOn = false;
    this.destroyed = false; this.mounted = false;
  }

  on(ev, fn) { this.listeners[ev]?.add(fn); return () => this.listeners[ev]?.delete(fn); }
  emit(ev, data) { for (const f of this.listeners[ev] ?? []) { try { f(data); } catch (e) { console.error(e); } } }

  get beatsPerBar() { return beatsOfSig(this.sig); }
  get barDuration() { return barDurationSec(this.bpm, this.beatsPerBar); }
  get speed() { return this.layout ? pxPerSecond(this.layout.barWidth, this.beatsPerBar, this.bpm) : 0; }

  // ------------------------------------------------------------------ DOM
  mount(container) {
    this.container = container;
    this.track = h("div", { class: "sp-track" });
    this.veil = h("div", { class: "sp-veil", "aria-hidden": "true" });
    this.line = h("div", { class: "sp-line", "aria-hidden": "true" });
    this.countEl = h("div", { class: "sp-count", "aria-hidden": "true" });
    this.pitchEl = h("div", { class: "sp-pitch", "aria-hidden": "true", hidden: true });
    this.viewport = h("div", { class: "sp-viewport", role: "group", tabindex: "0", "aria-label": "Partition défilante", onclick: e => this.onTap(e) },
      this.track, this.veil, this.line, this.countEl, this.pitchEl);
    this.barEl = h("span", { class: "sp-bar" }, "Mesure 1");
    this.progressBar = h("i");
    this.progress = h("div", { class: "progress sp-progress", role: "progressbar", "aria-label": "Avancement", "aria-valuemin": "0", "aria-valuemax": "100", "aria-valuenow": "0" }, this.progressBar);
    this.statusEl = h("div", { class: "status sp-status", role: "status" }, " ");

    this.startBtn = h("button", { class: "btn big", type: "button", onclick: () => this.onMainButton() });
    this.stopBtn = h("button", { class: "btn secondary", type: "button", onclick: () => this.stop() }, icon("stop", 18), "Arrêter");
    this.backBtn = h("button", { class: "btn secondary small", type: "button", "aria-label": "Reculer d'une ligne", onclick: () => this.jumpLine(-1) }, icon("back", 16), "Ligne précédente");
    this.fwdBtn = h("button", { class: "btn secondary small", type: "button", "aria-label": "Avancer d'une ligne", onclick: () => this.jumpLine(1) }, "Ligne suivante", icon("skip", 16));

    this.bpmVal = h("span", { class: "val" });
    this.bpmInput = h("input", { type: "range", min: BPM_MIN, max: BPM_MAX, step: 1, value: this.bpm, "aria-label": "Tempo en battements par minute", oninput: () => this.setBpm(Number(this.bpmInput.value)) });
    this.presets = [50, 60, 80, 100, 120].map(v => h("button", { type: "button", class: "chip-btn", onclick: () => this.setBpm(v) }, String(v)));
    this.sigSelect = h("select", { "aria-label": "Signature rythmique", onchange: () => this.setTimeSig(this.sigSelect.value) },
      TIME_SIGS.map(t => h("option", { value: t.id, selected: t.id === this.sig }, t.id)));
    this.metroInput = h("input", { type: "checkbox", onchange: () => { this.metronome = this.metroInput.checked; } });
    this.pitchInput = h("input", { type: "checkbox", onchange: () => this.setShowPitch(this.pitchInput.checked) });
    this.zoomInput = h("input", { type: "range", min: 70, max: 170, step: 5, value: 100, "aria-label": "Taille de la partition", oninput: () => { this.zoom = Number(this.zoomInput.value) / 100; this.resize(); } });

    this.opts = h("details", { class: "options sp-options", open: true },
      h("summary", { class: "options-summary" }, "Tempo et réglages"),
      h("div", { class: "controls-grid" },
        h("div", {}, h("div", { class: "field" }, h("label", {}, "Tempo (battements par minute)", this.bpmVal), this.bpmInput,
          h("div", { class: "chips", style: { margin: "4px 0 0" } }, this.presets)),
        h("div", { class: "field" }, h("label", {}, "Signature rythmique ", this.sigSelect))),
        h("div", {}, h("label", { class: "sp-check" }, this.metroInput, " Métronome (le décompte d'une mesure reste)"),
          h("label", { class: "sp-check" }, this.pitchInput, " Afficher ma justesse (micro, sans jugement)"),
          h("div", { class: "field" }, h("label", {}, "Taille"), this.zoomInput))));

    this.root = h("div", { class: "strip-player" }, this.opts,
      h("div", { class: "hud sp-hud" }, h("div", { class: "left" }, this.barEl), h("div", {}), h("div", { class: "right small muted" }, this.rateEl = h("span"))),
      this.viewport, this.progress,
      h("div", { class: "btn-row play-controls" }, this.startBtn, this.stopBtn),
      h("div", { class: "btn-row sp-lines" }, this.backBtn, this.fwdBtn),
      this.statusEl,
      h("p", { class: "small muted center sp-hint" }, "Espace : pause · ←/→ : mesure · ↑/↓ : ligne · touchez la partition pour sauter à une mesure."));
    container.append(this.root);

    this.onKey = e => this.handleKey(e);
    document.addEventListener("keydown", this.onKey);
    this.onVis = () => { if (document.hidden && this.state === "playing") this.pause(); };
    document.addEventListener("visibilitychange", this.onVis);
    this.ro = typeof ResizeObserver === "function" ? new ResizeObserver(() => this.resize()) : null;
    this.ro?.observe(this.viewport);
    this.mounted = true;
    this.refreshControls();
    return this;
  }

  // ------------------------------------------------------------------ data
  /** manifest = content of data/strips/<id>.json. opts: { title, timeSig, bpm } */
  async load(manifest, { title = "", timeSig, bpm } = {}) {
    const v = validateManifest(manifest);
    if (!v.ok) throw new Error("Bandes indisponibles : " + v.errors[0]);
    this.stopInternal();
    this.manifest = manifest; this.title = title || manifest.pieceId;
    this.layout = buildLayout(manifest.systems);
    if (timeSig && TIME_SIGS.some(t => t.id === timeSig)) { this.sig = timeSig; this.sigSelect.value = timeSig; }
    if (bpm) { this.bpm = clampN(Math.round(bpm), BPM_MIN, BPM_MAX); this.bpmInput.value = this.bpm; }
    this.buildStrips();
    this.pos = this.startPos = this.layout.edges[0];
    this.setBar(0, true);
    this.resize();
    this.updateRate();
    this.setState("idle");
    return this;
  }

  buildStrips() {
    const L = this.layout;
    this.track.replaceChildren();
    this.imgs = L.strips.map((s, i) => {
      const img = h("img", { class: "sp-strip", alt: `Partition de ${this.title}, ligne ${i + 1}`, draggable: "false", decoding: "async" });
      img.dataset.src = s.img;
      img.addEventListener("error", () => { img.classList.add("broken"); });
      this.track.append(img);
      return img;
    });
    this.maxAbove = Math.max(...L.strips.map(s => s.staffTop));
    this.maxBelow = Math.max(...L.strips.map(s => s.height - s.staffTop));
  }

  /** Lazy loading: the strips around the reading line plus the next ones. */
  ensureLoaded() {
    if (!this.layout) return;
    const k = stripIndexAt(this.layout.strips, this.pos);
    const vis = this.viewport.clientWidth / this.scale;     // image px visible
    let last = k;
    for (let i = k; i < this.layout.strips.length; i++) { if (this.layout.strips[i].x < this.pos + vis) last = i; }
    const from = Math.max(0, k - 1), to = Math.min(this.imgs.length - 1, last + PRELOAD_AHEAD);
    for (let i = from; i <= to; i++) { const im = this.imgs[i]; if (!im.src && im.dataset.src) im.src = im.dataset.src; }
  }

  resize() {
    if (!this.layout || !this.mounted) return;
    const w = this.viewport.clientWidth || 800;
    const avgStaff = median(this.layout.strips.map(s => s.staffHeight));
    const target = (w < 560 ? 54 : w < 900 ? 62 : 72) * this.zoom;       // css px for the five-line staff (min ~48)
    this.scale = Math.max(48 * 0.9, target) / avgStaff;
    const sc = this.scale;
    this.layout.strips.forEach((s, i) => {
      const im = this.imgs[i];
      im.style.width = s.width * sc + "px"; im.style.height = s.height * sc + "px";
      im.style.marginTop = (this.maxAbove - s.staffTop) * sc + "px";
    });
    this.viewport.style.height = Math.ceil((this.maxAbove + this.maxBelow) * sc + 8) + "px";
    this.syncSpeedAttr();
    this.draw();
  }

  // --------------------------------------------------------------- drawing
  displayPos() {
    if (!reduceMotion() || this.state !== "playing" && this.state !== "countin") return this.pos;
    return xOfBar(this.layout.edges, barIndexAt(this.layout.edges, this.pos));   // step by bars
  }

  draw() {
    if (!this.layout) return;
    const w = this.viewport.clientWidth;
    const readX = w * READ_LINE;
    const p = this.displayPos();
    this.track.style.transform = `translate3d(${(readX - p * this.scale).toFixed(2)}px,0,0)`;
    this.veil.style.width = readX + "px";
    this.line.style.left = readX + "px";
    this.countEl.style.left = readX + "px";
    this.pitchEl.style.left = readX + "px";
    this.ensureLoaded();
    const bar = barIndexAt(this.layout.edges, this.pos);
    if (bar !== this.bar) this.setBar(bar);
    const total = this.layout.edges[this.layout.edges.length - 1] - this.startOfMusic();
    const frac = clampN((this.pos - this.startOfMusic()) / Math.max(1, total), 0, 1);
    this.progressBar.style.width = (frac * 100).toFixed(1) + "%";
  }

  startOfMusic() { return this.layout.edges[0]; }

  setBar(i, silent = false) {
    this.bar = i;
    this.barEl.textContent = `Mesure ${i + 1} / ${this.layout.barCount}`;
    const frac = Math.round(((this.pos - this.startOfMusic()) / Math.max(1, this.layout.edges.at(-1) - this.startOfMusic())) * 100);
    this.progress.setAttribute("aria-valuenow", String(clampN(frac, 0, 100)));
    if (!silent) this.emit("bar", { bar: i, bars: this.layout.barCount });
  }

  updateRate() {
    this.bpmVal.textContent = ` ${this.bpm} bpm`;
    this.bpmInput.value = this.bpm;
    this.rateEl.textContent = `${barsPerMinute(this.bpm, this.beatsPerBar).toFixed(1).replace(".", ",")} mesures par minute · 1 mesure = ${this.barDuration.toFixed(1).replace(".", ",")} s`;
    this.presets.forEach(b => b.classList.toggle("active", Number(b.textContent) === this.bpm));
    this.syncSpeedAttr();
  }

  /** Scroll speed in css px per second, exposed for tests and styling. */
  syncSpeedAttr() { if (this.viewport) this.viewport.dataset.speed = (this.speed * this.scale).toFixed(2); }

  // ---------------------------------------------------------------- control
  setBpm(v) { this.bpm = clampN(Math.round(v) || DEFAULT_BPM, BPM_MIN, BPM_MAX); this.updateRate(); this.nextBeat = Math.ceil(this.clock / this.beatDur() - 1e-6); }
  setTimeSig(sig) { if (!TIME_SIGS.some(t => t.id === sig)) return; this.sig = sig; this.sigSelect.value = sig; this.updateRate(); this.nextBeat = Math.ceil(this.clock / this.beatDur() - 1e-6); }
  beatDur() { return 60 / this.bpm; }

  onMainButton() {
    if (this.state === "idle" || this.state === "finished") this.start();
    else if (this.state === "paused") this.resume();
    else this.pause();
  }

  async start() {
    if (!this.layout || this.state === "playing" || this.state === "countin") return;
    if (this.state === "finished" || this.pos >= this.layout.edges.at(-1) - 1) { this.pos = this.startPos = this.layout.edges[0]; }
    const token = (this.starting = (this.starting || 0) + 1);   // a second click during the audio unlock must not restart
    await resumeAudio().catch(() => {});
    if (this.destroyed || (this.state !== "idle" && this.state !== "finished") || this.starting !== token) return;
    this.starting = 0;
    this.clock = -this.barDuration;            // one bar of count-in
    this.nextBeat = -this.beatsPerBar;
    this.last = performance.now();
    this.setState("countin");
    announce("C'est parti : décompte d'une mesure.");
    this.loop();
  }

  pause() {
    if (this.state !== "playing" && this.state !== "countin") return;
    this.pausedFrom = this.state;
    cancelAnimationFrame(this.raf);
    this.setState("paused");
    announce("Pause.");
  }

  resume() {
    if (this.state !== "paused") return;
    this.last = performance.now();
    this.setState(this.pausedFrom ?? "playing");
    announce("Reprise.");
    this.loop();
  }

  stop() {
    this.stopInternal();
    if (!this.layout) return;
    this.pos = this.startPos;
    this.draw();
    this.setState("idle");
    announce("Arrêté.");
  }

  stopInternal() {
    cancelAnimationFrame(this.raf);
    this.raf = 0;
    this.state = "idle";
    this.countEl.textContent = "";
  }

  loop() {
    cancelAnimationFrame(this.raf);
    const frame = now => {
      if (this.destroyed || (this.state !== "playing" && this.state !== "countin")) return;
      const dt = Math.min(0.25, Math.max(0, (now - this.last) / 1000));
      this.last = now;
      this.clock += dt;
      this.clickBeats();
      if (this.state === "countin") {
        const n = Math.max(1, Math.ceil(-this.clock / this.beatDur() - 1e-6));
        this.countEl.textContent = String(Math.min(n, this.beatsPerBar));
        if (this.clock >= 0) { this.countEl.textContent = ""; this.setState("playing"); announce("Jouez !"); }
      } else {
        this.pos += this.speed * dt;
        const end = this.layout.edges.at(-1);
        if (this.pos >= end) { this.pos = end; this.draw(); this.finish(); return; }
      }
      this.draw();
      this.raf = requestAnimationFrame(frame);
    };
    this.raf = requestAnimationFrame(frame);
  }

  clickBeats() {
    const bd = this.beatDur();
    while (this.nextBeat * bd <= this.clock + 0.05) {
      const k = this.nextBeat++;
      const counting = k < 0;
      if (!counting && !this.metronome) continue;
      if (!this.synth) continue;
      try {
        const c = getAudioContext();
        const at = c.currentTime + Math.max(0, k * bd - this.clock) - (this.synth.outputLatency || 0);
        this.synth.click({ at: Math.max(c.currentTime, at), accent: ((k % this.beatsPerBar) + this.beatsPerBar) % this.beatsPerBar === 0 });
      } catch { /* audio unavailable: silent */ }
    }
  }

  finish() {
    cancelAnimationFrame(this.raf);
    this.setState("finished");
    this.emit("end", {});
    announce("Morceau terminé.");
  }

  /** Move the reading line to the start of bar i (also while idle: the next start begins there). */
  seekToBar(i) {
    if (!this.layout) return;
    const bar = clampN(Math.round(i), 0, this.layout.barCount - 1);
    this.pos = xOfBar(this.layout.edges, bar);
    if (this.state === "idle" || this.state === "finished") { this.startPos = this.pos; if (this.state === "finished") this.setState("idle"); }
    this.clock = Math.max(this.clock, 0); this.nextBeat = Math.ceil(this.clock / this.beatDur() - 1e-6);
    this.draw();
  }

  jumpBar(dir) { this.seekToBar(barIndexAt(this.layout.edges, this.pos + 1e-3) + dir); }

  /** Reculer / Avancer d'une ligne (one strip). Going back first returns to the start of the current line. */
  jumpLine(dir) {
    if (!this.layout) return;
    const S = this.layout.strips;
    let k = stripIndexAt(S, this.pos);
    const first = i => (i === 0 ? this.layout.edges[0] : S[i].first);
    if (dir > 0) k = Math.min(S.length - 1, k + 1);
    else if (this.pos - first(k) <= this.layout.barWidth * 0.6) k = Math.max(0, k - 1);
    this.pos = first(k);
    if (this.state === "idle" || this.state === "finished") { this.startPos = this.pos; if (this.state === "finished") this.setState("idle"); }
    this.draw();
    this.statusEl.textContent = `Ligne ${k + 1} sur ${S.length}`;
  }

  onTap(e) {
    if (!this.layout || e.target.closest?.("button")) return;
    const r = this.viewport.getBoundingClientRect();
    const x = this.pos + (e.clientX - r.left - r.width * READ_LINE) / this.scale;
    this.seekToBar(barIndexAt(this.layout.edges, x));
    this.statusEl.textContent = `Mesure ${this.bar + 1}`;
  }

  handleKey(e) {
    if (!this.layout || e.defaultPrevented || e.ctrlKey || e.metaKey || e.altKey) return;
    const tag = e.target?.tagName;
    const typing = ["INPUT", "SELECT", "TEXTAREA"].includes(tag);
    if (e.key === " " && !["INPUT", "SELECT", "TEXTAREA", "BUTTON", "A", "SUMMARY"].includes(tag)) { e.preventDefault(); this.onMainButton(); return; }
    if (typing && tag !== "INPUT") return;
    if (typing && e.target.type === "range") return;
    if (e.key === "ArrowLeft") { e.preventDefault(); this.jumpBar(-1); }
    else if (e.key === "ArrowRight") { e.preventDefault(); this.jumpBar(1); }
    else if (e.key === "ArrowUp" || e.key === "PageUp") { e.preventDefault(); this.jumpLine(-1); }
    else if (e.key === "ArrowDown" || e.key === "PageDown") { e.preventDefault(); this.jumpLine(1); }
    else if (e.key === "Escape" && this.state !== "idle") { e.preventDefault(); this.stop(); }
  }

  // ------------------------------------------------------------ live pitch
  async setShowPitch(on) {
    this.showPitch = on; this.pitchInput.checked = on;
    this.pitchEl.hidden = !on;
    if (!on) { this.releaseMic(); return; }
    if (!this.mic) return;
    const ok = await this.mic.acquire("strips");
    if (!this.showPitch || this.destroyed) { if (ok) this.mic.release("strips"); return; }
    if (!ok) { this.showPitch = false; this.pitchInput.checked = false; this.pitchEl.hidden = true; this.statusEl.textContent = this.mic.error || "Micro indisponible."; return; }
    this.micOn = true;
    let lastText = "";
    this.offMic = this.mic.subscribe(f => {
      let text = "";
      if (f.voiced && f.freq) {
        const m = freqToMidi(f.freq, 440);
        const cents = Math.round(centsFromMidi(f.freq, Math.round(m), 440));
        text = `${midiToName(Math.round(m)).display} ${cents > 0 ? "+" : ""}${cents}¢`;
      }
      if (text !== lastText) { lastText = text; this.pitchEl.textContent = text; }
    });
  }

  releaseMic() {
    this.offMic?.(); this.offMic = null;
    if (this.micOn) { this.mic?.release("strips"); this.micOn = false; }
    if (this.pitchEl) this.pitchEl.textContent = "";
  }

  // ---------------------------------------------------------------- state
  setState(s) {
    this.state = s;
    this.refreshControls();
    this.emit("state", { state: s, bar: this.bar, bars: this.layout?.barCount ?? 0 });
  }

  refreshControls() {
    if (!this.mounted) return;
    const s = this.state, active = s === "playing" || s === "countin";
    const label = active ? "Pause" : s === "paused" ? "Reprendre" : "Démarrer";
    this.startBtn.replaceChildren(icon(active ? "pause" : "play", 20), label);
    this.stopBtn.hidden = s === "idle";
    this.root.dataset.state = s;
    this.statusEl.textContent = { idle: " ", countin: "Décompte…", playing: "Jouez !", paused: "En pause.", finished: "Terminé." }[s] ?? " ";
  }

  destroy() {
    this.destroyed = true;
    cancelAnimationFrame(this.raf);
    this.releaseMic();
    document.removeEventListener("keydown", this.onKey);
    document.removeEventListener("visibilitychange", this.onVis);
    this.ro?.disconnect();
    this.root?.remove();
    for (const k of Object.keys(this.listeners)) this.listeners[k].clear();
    this.mounted = false;
  }
}
