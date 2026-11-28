// Canvas renderer for the scrolling piano-roll: notes travel right → left toward the
// "now" line; the player's live pitch is drawn as a trace, coloured by intonation.
// Pure drawing: it owns no game state (see session.js) and is fed a snapshot per frame.

import { midiToName, suggestFingering, OPEN_STRINGS } from "../core/music.js";

const COLORS = {
  bg: "#17110d", grid: "rgba(201,138,63,0.10)", gridStrong: "rgba(201,138,63,0.32)", bar: "rgba(201,138,63,0.22)",
  text: "#a6927c", textStrong: "#f3ead9", now: "#f3ead9", good: "#6fae7f", near: "#c98a3f", bad: "#c15c53",
  strings: { Sol: "#d4915a", "Ré": "#6aa5c8", La: "#a98fd0", Mi: "#d4799a" },
};

export const stringOf = midi => (midi < 62 ? "Sol" : midi < 69 ? "Ré" : midi < 76 ? "La" : "Mi");
export const stringColor = midi => COLORS.strings[stringOf(midi)];

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

function roundRect(g, x, y, w, h, r) {
  const rr = Math.min(r, w / 2, h / 2);
  g.beginPath();
  g.moveTo(x + rr, y);
  g.arcTo(x + w, y, x + w, y + h, rr); g.arcTo(x + w, y + h, x, y + h, rr);
  g.arcTo(x, y + h, x, y, rr); g.arcTo(x, y, x + w, y, rr);
  g.closePath();
}

export class RollRenderer {
  constructor(canvas) {
    this.canvas = canvas;
    this.g = canvas.getContext("2d");
    this.w = 0; this.h = 0;
    this.yMin = null; this.yMax = null;
    this.resize();
  }

  resize() {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const r = this.canvas.getBoundingClientRect();
    this.w = Math.max(200, Math.round(r.width)); this.h = Math.max(160, Math.round(r.height));
    this.canvas.width = this.w * dpr; this.canvas.height = this.h * dpr;
    this.g.setTransform(dpr, 0, 0, dpr, 0, 0);
  }

  /**
   * @param {object} s snapshot: { song, items, pos, spb, now, trail, mode, waiting, showNames, showFingers,
   *                               section:{fromBeat,toBeat}|null, activeIndex }
   */
  draw(s) {
    const g = this.g, W = this.w, H = this.h;
    const axis = W < 520 ? 40 : 52;
    const ppb = clamp((W - axis) / 9, 38, 120);        // pixels per beat
    const nowX = axis + ppb * 2.1;
    const x = beat => nowX + (beat - s.pos) * ppb;
    const beatAtX = px => s.pos + (px - nowX) / ppb;
    const bpb = s.song.beatsPerBar;

    // vertical range follows what is on screen, smoothly
    const b0 = beatAtX(axis), b1 = beatAtX(W);
    let lo = Infinity, hi = -Infinity;
    for (const it of s.items) {
      if (it.note.start + it.note.dur < b0 || it.note.start > b1) continue;
      lo = Math.min(lo, it.note.midi); hi = Math.max(hi, it.note.midi);
    }
    if (lo === Infinity) { lo = s.items[0]?.note.midi ?? 60; hi = lo; }
    const span = Math.max(hi - lo + 4, 12);
    const mid = (hi + lo) / 2;
    const tMin = mid - span / 2, tMax = mid + span / 2;
    this.yMin = this.yMin == null ? tMin : this.yMin + (tMin - this.yMin) * 0.12;
    this.yMax = this.yMax == null ? tMax : this.yMax + (tMax - this.yMax) * 0.12;
    const padY = 14;
    const lane = (H - padY * 2) / (this.yMax - this.yMin);
    const y = midi => H - padY - (midi - this.yMin) * lane - lane / 2;

    g.clearRect(0, 0, W, H);
    g.fillStyle = COLORS.bg; g.fillRect(0, 0, W, H);

    // section shading (outside the chosen bars is dimmed)
    if (s.section) {
      g.fillStyle = "rgba(0,0,0,0.38)";
      const fx = x(s.section.fromBeat), tx = x(s.section.toBeat);
      if (fx > axis) g.fillRect(axis, 0, fx - axis, H);
      if (tx < W) g.fillRect(Math.max(axis, tx), 0, W - Math.max(axis, tx), H);
    }

    // pitch grid
    const first = Math.ceil(this.yMin), last = Math.floor(this.yMax);
    g.lineWidth = 1; g.font = "11px system-ui, sans-serif"; g.textBaseline = "middle";
    const openMidis = new Map(OPEN_STRINGS.map(o => [o.midi, o.name]));
    for (let m = first; m <= last; m++) {
      const yy = Math.round(y(m)) + 0.5;
      const isOpen = openMidis.has(m);
      g.strokeStyle = isOpen ? COLORS.gridStrong : COLORS.grid;
      g.beginPath(); g.moveTo(axis, yy); g.lineTo(W, yy); g.stroke();
    }

    // bar lines + numbers
    const firstBar = Math.max(0, Math.floor(b0 / bpb)), lastBar = Math.ceil(b1 / bpb);
    g.font = "10px system-ui, sans-serif"; g.textBaseline = "top";
    for (let b = firstBar; b <= lastBar; b++) {
      const bx = Math.round(x(b * bpb)) + 0.5;
      if (bx < axis || bx > W) continue;
      g.strokeStyle = COLORS.bar; g.beginPath(); g.moveTo(bx, 0); g.lineTo(bx, H); g.stroke();
      g.fillStyle = COLORS.text; g.textAlign = "left"; g.fillText(String(b + 1), bx + 4, 3);
    }

    // notes
    const noteH = clamp(lane * 0.82, 9, 30);
    for (const it of s.items) {
      const n = it.note;
      const nx = x(n.start), nw = Math.max(4, n.dur * ppb - 3);
      if (nx + nw < axis || nx > W) continue;
      const ny = y(n.midi) - noteH / 2;
      const active = s.pos >= n.start && s.pos < n.start + n.dur;
      const base = stringColor(n.midi);
      let fill = base, alpha = 0.88, stroke = null;
      if (it.status === "perfect" || it.status === "good") { fill = COLORS.good; alpha = 0.95; }
      else if (it.status === "off") { fill = COLORS.near; alpha = 0.95; }
      else if (it.status === "miss") { fill = COLORS.bad; alpha = 0.5; stroke = COLORS.bad; }
      const dim = n.start + n.dur < s.pos && it.status === "pending" ? 0.45 : 1;
      g.save();
      g.globalAlpha = alpha * dim;
      if (active) {            // cheap glow (shadowBlur is very slow on software canvases)
        g.globalAlpha = 0.22 * dim; g.fillStyle = base;
        roundRect(g, nx - 4, ny - 4, nw + 8, noteH + 8, 9); g.fill();
        g.globalAlpha = alpha * dim;
      }
      g.fillStyle = fill;
      roundRect(g, nx, ny, nw, noteH, 6); g.fill();
      g.restore();
      if (stroke) { g.save(); g.strokeStyle = stroke; g.setLineDash([4, 3]); g.lineWidth = 1.5; roundRect(g, nx, ny, nw, noteH, 6); g.stroke(); g.restore(); }
      if (s.mode === "wait" && s.waiting && s.activeIndex === it.index) {
        g.save(); g.strokeStyle = COLORS.textStrong; g.lineWidth = 2; g.globalAlpha = 0.5 + 0.5 * Math.sin(s.now * 6);
        roundRect(g, nx - 3, ny - 3, nw + 6, noteH + 6, 8); g.stroke(); g.restore();
      }
      if (s.showNames && nw >= 26 && noteH >= 13) {
        g.fillStyle = it.status === "miss" || dim < 1 ? COLORS.textStrong : "#1a1410"; g.font = `600 ${clamp(noteH * 0.5, 10, 13)}px system-ui, sans-serif`;
        g.textAlign = "left"; g.textBaseline = "middle";
        g.fillText(midiToName(n.midi).short, nx + 7, ny + noteH / 2 + 0.5);
      }
      if (s.showFingers && nw >= 14 && lane >= 9) {
        const f = suggestFingering(n.midi);
        if (f) {
          g.fillStyle = COLORS.text; g.font = "10px system-ui, sans-serif"; g.textAlign = "left"; g.textBaseline = "bottom";
          g.fillText(f.finger === 0 ? "○" : String(f.finger), nx + 2, ny - 1);
        }
      }
    }

    // live pitch trace (coloured by intonation vs the note being played at that moment)
    if (s.trail.length > 1) {
      g.lineWidth = 3; g.lineCap = "round";
      for (let i = 1; i < s.trail.length; i++) {
        const a = s.trail[i - 1], b = s.trail[i];
        if (a.midi == null || b.midi == null || b.t - a.t > 0.12) continue;
        const ax = s.mode === "wait" ? nowX - (s.now - a.t) * (ppb / s.spb) : x(a.b);
        const bx = s.mode === "wait" ? nowX - (s.now - b.t) * (ppb / s.spb) : x(b.b);
        if (bx < axis) continue;
        g.strokeStyle = COLORS[b.cls] ?? COLORS.textStrong;
        g.beginPath(); g.moveTo(ax, y(a.midi)); g.lineTo(bx, y(b.midi)); g.stroke();
      }
    }

    // the "now" line
    g.save();
    g.strokeStyle = COLORS.now; g.globalAlpha = 0.18; g.lineWidth = 7;
    g.beginPath(); g.moveTo(nowX, 0); g.lineTo(nowX, H); g.stroke();
    g.globalAlpha = 0.85; g.lineWidth = 2;
    g.beginPath(); g.moveTo(nowX, 0); g.lineTo(nowX, H); g.stroke();
    g.restore();
    const head = s.trail[s.trail.length - 1];
    if (head && head.midi != null && s.now - head.t < 0.15) {
      g.fillStyle = COLORS[head.cls] ?? COLORS.textStrong;
      g.beginPath(); g.arc(nowX, y(head.midi), 6, 0, Math.PI * 2); g.fill();
      g.strokeStyle = COLORS.bg; g.lineWidth = 2; g.stroke();
    }

    // left axis (opaque so notes slide "under" it)
    g.fillStyle = "#1d1611"; g.fillRect(0, 0, axis, H);
    g.strokeStyle = COLORS.gridStrong; g.beginPath(); g.moveTo(axis + 0.5, 0); g.lineTo(axis + 0.5, H); g.stroke();
    g.textAlign = "right"; g.textBaseline = "middle";
    for (let m = first; m <= last; m++) {
      const yy = y(m);
      if (yy < 8 || yy > H - 8) continue;
      if (openMidis.has(m)) {
        g.fillStyle = COLORS.strings[openMidis.get(m)]; g.font = "600 11px system-ui, sans-serif";
        g.fillText(openMidis.get(m), axis - 6, yy);
      } else if (lane >= 12 && [0, 2, 4, 5, 7, 9, 11].includes(((m % 12) + 12) % 12)) {
        g.fillStyle = COLORS.text; g.font = "10px system-ui, sans-serif";
        g.fillText(midiToName(m).short + midiToName(m).octave, axis - 6, yy);
      }
    }
  }
}
