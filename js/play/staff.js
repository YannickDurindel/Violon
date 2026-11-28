// Real sheet-music view for the "Jouer" screen: an engraved treble staff scrolls right → left
// under a fixed header (clef, key signature, time signature) while the notes are judged.
// Drop-in replacement for RollRenderer — same constructor / resize() / draw(snapshot) contract.
//
// INTEGRATION (js/features/play.js, ≈10 lines — done by the coordinator, see docs/NOTATION.md):
//   import { StaffRenderer, loadStaffFont } from "../play/staff.js";
//   // a "Partition / Rouleau" toggle stored in settings (view: "staff" | "roll"):
//   const make = () => (settings().view === "roll" ? new RollRenderer(canvas) : new StaffRenderer(canvas));
//   renderer ??= make();                      // same place as `new RollRenderer(canvas)`
//   await loadStaffFont();                    // optional: draw() redraws itself when the font arrives
//   renderer.resize();                        // on window / ResizeObserver changes, as today
//   renderer.draw(snapshot(pos, now));        // every frame, unchanged snapshot
//   // `renderer.yMin = renderer.yMax = null` in play.js is harmless (ignored here).
//
// Snapshot: { song, items, pos, spb, now, trail, mode, waiting, showNames, showFingers, section, activeIndex }.
// Glyphs come from the SMuFL font Bravura (SIL OFL 1.1, subset in assets/fonts/); all geometry is in
// "staff spaces" (distance between two staff lines), so the whole drawing scales with `space`.

import { engraveSong } from "./engrave.js";
import { midiToName, suggestFingering } from "../core/music.js";

export const supports = song => !!song && Array.isArray(song.notes) && song.notes.length > 0;

// ---------------------------------------------------------------- font
const FONT = "ViolonBravura";
let fontPromise = null;
let fontOk = false;
const listeners = new Set();

/** Load the music font once. Resolves to true when usable (false: the renderer uses simple shapes). */
export function loadStaffFont() {
  if (fontPromise) return fontPromise;
  fontPromise = (async () => {
    try {
      if (typeof FontFace === "undefined" || typeof document === "undefined") return false;
      const face = new FontFace(FONT, `url(${new URL("../../assets/fonts/Bravura-subset.woff2", import.meta.url).href})`);
      await face.load();
      document.fonts.add(face);
      fontOk = true;
    } catch { fontOk = false; }
    for (const fn of listeners) fn();
    return fontOk;
  })();
  return fontPromise;
}

// SMuFL code points
const G = {
  gClef: "", whole: "", half: "", black: "",
  sharp: "", flat: "", natural: "",
  restWhole: "", restHalf: "", restQuarter: "", rest8: "", rest16: "",
  flag8Up: "", flag8Down: "", flag16Up: "", flag16Down: "",
  dot: "", digit0: 0xE080, commonTime: "", cutTime: "",
};
const NH_W = 1.18, NH_WHOLE = 1.688;                      // notehead widths (spaces)
const ACC_W = { sharp: 1.0, flat: 0.9, natural: 0.67 };

// ---------------------------------------------------------------- palette
const COLORS = {
  // "paper" palette: black engraving on warm white, like a printed score
  bg: "#fbf8f0", header: "#fbf8f0", ink: "#15110d", staff: "rgba(21,17,13,0.75)", faint: "rgba(21,17,13,0.42)",
  text: "#6b5b4b", textStrong: "#15110d", now: "#c2410c", finger: "#8a5a14",
  good: "#1f8f4e", near: "#c77700", bad: "#c62828",
};
const STATUS_COLOR = { perfect: COLORS.good, good: COLORS.good, off: COLORS.near, miss: COLORS.bad };

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const sqr = Math.sqrt;

function digitsOf(n) { return String(n).split("").map(Number); }

export class StaffRenderer {
  constructor(canvas) {
    this.canvas = canvas;
    this.g = canvas.getContext("2d");
    this.w = 0; this.h = 0; this.dpr = 1;
    this.song = null; this.model = null; this.prep = null; this.lay = null;
    this.frame = 0;
    this._last = null;
    this._redraw = () => { if (this._last) this.draw(this._last); };
    listeners.add(this._redraw);
    this.yMin = this.yMax = null;                         // RollRenderer compatibility (ignored)
    loadStaffFont();
    this.resize();
  }

  destroy() { listeners.delete(this._redraw); }

  resize() {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const r = this.canvas.getBoundingClientRect();
    this.w = Math.max(200, Math.round(r.width)); this.h = Math.max(160, Math.round(r.height));
    this.dpr = dpr;
    this.canvas.width = this.w * dpr; this.canvas.height = this.h * dpr;
    this.g.setTransform(dpr, 0, 0, dpr, 0, 0);
    this.lay = null;
  }

  // ------------------------------------------------------------ preparation (cached per song / size)
  _prepare(song) {
    if (this.song === song && this.model) return;
    this.song = song;
    this.model = engraveSong(song);
    const m = this.model;
    const ev = m.events;
    const tuplets = [];
    // tuplet groups ("3" numerals)
    const groups = new Map();
    for (const e of ev) {
      if (!e.tuplet) continue;
      const nominal = e.value === "half" ? 2 : e.value === "quarter" ? 1 : e.value === "eighth" ? 0.5 : 0.25;
      const key = e.value + ":" + Math.floor(e.start / (2 * nominal) + 1e-6);
      let gr = groups.get(key);
      if (!gr) { gr = { events: [], x0: e.start, x1: e.start + e.dur }; groups.set(key, gr); tuplets.push(gr); }
      gr.events.push(e); gr.x1 = Math.max(gr.x1, e.start + e.dur);
    }
    // chromatic position of every MIDI pitch (for the live-pitch marker)
    const stepOf = new Float32Array(128);
    for (let i = 0; i < 128; i++) stepOf[i] = m.spell(i).step;
    this.prep = { tuplets, stepOf, ends: ev.map(e => e.start + e.dur) };
    this.lay = null;
  }

  _layout() {
    const m = this.model, W = this.w, H = this.h;
    const ev = m.events;
    // vertical extent (in staff steps above the bottom line)
    let topS = 8, botS = 0;
    for (const e of ev) {
      if (e.type !== "note") continue;
      const hi = e.stemDir > 0 ? Math.max(e.stemTip, e.step + 1) : e.step + 1;
      const lo = e.stemDir < 0 ? Math.min(e.stemTip, e.step - 1) : e.step - 1;
      topS = Math.max(topS, hi); botS = Math.min(botS, lo);
    }
    const topExt = topS / 2 + 3.3;                         // + fingers row + bar numbers
    const botExt = -botS / 2 + 2.3;                        // + note names row
    const total = topExt + botExt;
    const space = clamp(Math.min((H - 10) / total, W / 31), 5.5, 10);   // small staff: more music per screen
    const padTop = (H - total * space) / 2;
    const yBottom = padTop + topExt * space;
    const ks = m.key.signature.length;
    const ts = m.timeSig;
    const tsDigits = Math.max(digitsOf(ts.num).length, digitsOf(ts.den).length);
    const tsW = ts.symbol ? 1.8 : tsDigits * 1.9;
    const clefX = 0.7 * space;
    const keyX = clefX + 2.7 * space + 0.5 * space;
    const tsX = keyX + (ks ? ks * 1.15 + 0.5 : 0) * space;
    const header = tsX + (tsW + 0.9) * space;
    const ppb = clamp((W - header) / 16, (W < 520 ? 2.2 : 2.8) * space, 6.5 * space);   // ~16 beats on screen: much slower scrolling
    const nowX = header + Math.min(1.0 * ppb, (W - header) * 0.22);
    this.lay = { space, yBottom, header, ppb, nowX, clefX, keyX, tsX, tsW, topS, botS, topExt, botExt, barOff: 0.55 * space };
    // cached header fade
    const gr = this.g.createLinearGradient(header, 0, header + space * 1.6, 0);
    gr.addColorStop(0, "rgba(251,248,240,0.95)"); gr.addColorStop(1, "rgba(251,248,240,0)");
    this.lay.fade = gr;
  }

  // ------------------------------------------------------------ drawing
  draw(s) {
    this._last = s;
    const g = this.g, W = this.w, H = this.h;
    if (!s || !s.song) { g.fillStyle = COLORS.bg; g.fillRect(0, 0, W, H); return; }
    this._prepare(s.song);
    if (!this.lay) this._layout();
    const L = this.lay, m = this.model, sp = L.space;
    const x = beat => L.nowX + (beat - s.pos) * L.ppb;
    const yS = step => L.yBottom - step * sp * 0.5;
    const b0 = s.pos - (L.nowX - L.header) / L.ppb - 1, b1 = s.pos + (W - L.nowX) / L.ppb + 1;
    this.frame++;

    g.clearRect(0, 0, W, H);
    g.fillStyle = COLORS.bg; g.fillRect(0, 0, W, H);

    // staff lines
    const lw = Math.max(1, sp * 0.13);
    g.fillStyle = COLORS.staff;
    for (let i = 0; i < 5; i++) g.fillRect(0, Math.round(yS(i * 2) - lw / 2), W, lw);

    // ---- scrolling area (clipped under the header)
    g.save();
    g.beginPath(); g.rect(L.header, 0, W - L.header, H); g.clip();

    if (s.section) {
      g.fillStyle = "rgba(110,98,86,0.22)";
      const fx = x(s.section.fromBeat), tx = x(s.section.toBeat);
      if (fx > L.header) g.fillRect(L.header, 0, fx - L.header, H);
      if (tx < W) g.fillRect(Math.max(L.header, tx), 0, W - Math.max(L.header, tx), H);
    }

    this._barlines(s, x, yS, b0, b1);

    if (fontOk) this._notes(s, x, yS, b0, b1); else this._fallback(s, x, yS, b0, b1);
    this._live(s, x, yS);

    // "now" line
    g.save();
    g.strokeStyle = COLORS.now; g.globalAlpha = 0.8; g.lineWidth = 2; g.shadowColor = COLORS.now; g.shadowBlur = 8;
    g.beginPath(); g.moveTo(L.nowX, yS(8) - sp * 2.2); g.lineTo(L.nowX, yS(0) + sp * 2.2); g.stroke();
    g.restore();
    g.restore();

    this._header(yS);
  }

  _barlines(s, x, yS, b0, b1) {
    const g = this.g, L = this.lay, m = this.model, sp = L.space;
    const bw = Math.max(1, sp * 0.16);
    const top = yS(8), bot = yS(0);
    g.fillStyle = COLORS.staff;
    g.font = `italic ${clamp(sp * 1.0, 10, 13)}px system-ui, sans-serif`; g.textAlign = "left"; g.textBaseline = "alphabetic";
    const bpb = m.timeSig.beatsPerBar;
    const first = Math.max(0, Math.floor(b0 / bpb)), last = Math.min(m.bars.length, Math.ceil(b1 / bpb) + 1);
    const numY = yS(8) - sp * 2.9;
    for (let b = first; b <= last; b++) {
      const bx = Math.round(x(b * bpb) - L.barOff);
      if (b >= 1 && b <= m.bars.length - 1) g.fillRect(bx - bw / 2, top, bw, bot - top);
      if (b === m.bars.length) {                              // final double barline
        g.fillRect(bx - sp * 0.45, top, bw, bot - top);
        g.fillRect(bx - sp * 0.1, top, sp * 0.5, bot - top);
      }
    }
    g.fillStyle = COLORS.text;
    for (let b = first; b < Math.min(last, m.bars.length); b++) {
      if (b === 0) continue;
      const bx = x(b * bpb) - L.barOff;
      g.fillText(String(b + 1), bx + 3, numY);
    }
  }

  _notes(s, x, yS, b0, b1) {
    const g = this.g, L = this.lay, m = this.model, sp = L.space, P = this.prep;
    const ev = m.events, items = s.items;
    // binary search: first event whose end >= b0 - 3
    let lo = 0, hi = ev.length;
    const from = b0 - 3;
    while (lo < hi) { const mid = (lo + hi) >> 1; if (P.ends[mid] < from) lo = mid + 1; else hi = mid; }
    const stemW = Math.max(1.1, sp * 0.12);
    const beamT = sp * 0.5;
    const fid = this.frame;

    // ledger lines (one batched path)
    g.strokeStyle = COLORS.staff; g.lineWidth = Math.max(1, sp * 0.16);
    g.beginPath();
    for (let i = lo; i < ev.length; i++) {
      const e = ev[i]; if (e.start > b1) break;
      if (e.type !== "note") continue;
      const cx = x(e.start), nw = (e.value === "whole" ? NH_WHOLE : NH_W) * sp;
      const l0 = e.step <= -2 ? -2 : 10, dl = e.step <= -2 ? -2 : 2;
      if (e.step <= -2 || e.step >= 10) {
        for (let l = l0; dl < 0 ? l >= e.step : l <= e.step; l += dl) {
          const yy = Math.round(yS(l)) + 0.5;
          g.moveTo(cx - nw / 2 - sp * 0.4, yy); g.lineTo(cx + nw / 2 + sp * 0.4, yy);
        }
      }
    }
    g.stroke();

    g.font = `${4 * sp}px ${FONT}`; g.textBaseline = "alphabetic"; g.textAlign = "left";
    for (let i = lo; i < ev.length; i++) {
      const e = ev[i]; if (e.start > b1) break;
      const cx = x(e.start);
      if (e.type === "rest") { this._rest(e, cx, x, yS, s); continue; }
      const item = items ? items[e.noteIndex] : null;
      const status = item ? item.status : "pending";
      const past = e.start + e.dur <= s.pos;
      let col = STATUS_COLOR[status] ?? COLORS.ink;
      const active = s.pos >= e.start && s.pos < e.start + e.dur;
      const dim = status === "pending" && past ? 0.45 : 1;
      g.fillStyle = col; g.strokeStyle = col;
      g.globalAlpha = dim;
      const nw = (e.value === "whole" ? NH_WHOLE : NH_W) * sp;
      const yN = yS(e.step);
      const left = cx - nw / 2;

      // accidental
      if (e.accidental) {
        const aw = ACC_W[e.accidental] * sp;
        g.fillText(G[e.accidental], left - aw - sp * 0.22, yN);
      }
      // stem
      const dir = e.stemDir;
      let stemX = 0, tipY = 0;
      if (dir) {
        tipY = yS(e.stemTip);
        stemX = dir > 0 ? left + nw - stemW / 2 : left + stemW / 2;
        const y0 = yN + (dir > 0 ? -sp * 0.1 : sp * 0.1);
        if (dir > 0) g.fillRect(stemX - stemW / 2, tipY, stemW, y0 - tipY);
        else g.fillRect(stemX - stemW / 2, y0, stemW, tipY - y0);
      }
      // notehead (the active one glows)
      const glyph = e.value === "whole" ? G.whole : e.value === "half" ? G.half : G.black;
      if (active) { g.shadowColor = status === "pending" ? "rgba(194,65,12,0.75)" : col; g.shadowBlur = sp * 1.3; }
      g.fillText(glyph, left, yN);
      if (active) g.shadowBlur = 0;
      // flags (single notes only)
      if (dir && !e.beam && e.flags) {
        const up = dir > 0;
        const fg = e.flags === 1 ? (up ? G.flag8Up : G.flag8Down) : (up ? G.flag16Up : G.flag16Down);
        g.fillText(fg, stemX - stemW / 2, tipY);
      }
      // dots
      if (e.dots) {
        const dy = yS(e.step % 2 === 0 ? e.step + 1 : e.step);
        g.fillText(G.dot, left + nw + sp * 0.3, dy);
      }
      // beams (once per group per frame)
      if (e.beam && e.beam._f !== fid) { e.beam._f = fid; g.globalAlpha = 1; this._beam(e.beam, x, yS, items, s.pos, stemW, beamT, nw); }
      g.globalAlpha = dim;
      // ties to the next note
      if (e.tieNext && i + 1 < ev.length) this._tie(e, ev[i + 1], x, yS);
      // awaited note (wait mode): pulsing ring
      if (s.mode === "wait" && s.waiting && s.activeIndex === e.noteIndex) {
        g.save(); g.globalAlpha = 0.45 + 0.45 * Math.sin(s.now * 6); g.strokeStyle = COLORS.textStrong; g.lineWidth = 2;
        g.beginPath(); g.ellipse(cx, yN, nw * 0.85, sp * 0.95, 0, 0, Math.PI * 2); g.stroke(); g.restore();
      }
      g.globalAlpha = 1;
    }

    // tuplet numerals
    g.font = `italic 600 ${clamp(sp * 1.1, 10, 16)}px system-ui, sans-serif`; g.textAlign = "center"; g.fillStyle = COLORS.text;
    for (const t of P.tuplets) {
      if (t.x1 < b0 || t.x0 > b1) continue;
      let topStep = 8, xs = 0, n = 0;
      for (const e of t.events) { if (e.type === "note") topStep = Math.max(topStep, e.stemDir > 0 ? e.stemTip : e.step + 1); xs += x(e.start); n++; }
      g.fillText("3", xs / n, yS(topStep) - sp * 0.5);
    }

    // finger numbers / note names
    if (s.showFingers || s.showNames) {
      g.textAlign = "center";
      const fs = clamp(sp * 1.05, 10, 15);
      g.font = `600 ${fs}px system-ui, sans-serif`;
      for (let i = lo; i < ev.length; i++) {
        const e = ev[i]; if (e.start > b1) break;
        if (e.type !== "note" || e.tiePrev) continue;
        const cx = x(e.start);
        if (cx < L.header - 10) continue;
        const past = e.start + e.dur <= s.pos;
        g.globalAlpha = past ? 0.5 : 1;
        if (s.showFingers) {
          const f = suggestFingering(e.midi);
          if (f) {
            const top = Math.max(8, e.stemDir > 0 ? e.stemTip : e.step + 1);
            g.fillStyle = COLORS.finger;
            g.fillText(f.finger === 0 ? "0" : String(f.finger), cx, yS(top + 1.4));
          }
        }
        if (s.showNames) {
          const bot = Math.min(0, e.stemDir < 0 ? e.stemTip : e.step - 1);
          g.fillStyle = COLORS.text; g.font = `600 ${fs}px system-ui, sans-serif`;
          g.fillText(midiToName(e.midi).short, cx, yS(bot - 1.2) + fs * 0.35);
        }
      }
      g.globalAlpha = 1;
    }
  }

  /** Font unavailable: plain shapes so the melody stays readable. */
  _fallback(s, x, yS, b0, b1) {
    const g = this.g, L = this.lay, sp = L.space, ev = this.model.events;
    for (const e of ev) {
      if (e.start > b1) break;
      if (e.type !== "note" || e.start + e.dur < b0) continue;
      const it = s.items ? s.items[e.noteIndex] : null;
      const col = it && STATUS_COLOR[it.status] ? STATUS_COLOR[it.status] : COLORS.ink;
      const cx = x(e.start), cy = yS(e.step);
      g.strokeStyle = g.fillStyle = col; g.lineWidth = Math.max(1, sp * 0.12);
      g.beginPath(); g.ellipse(cx, cy, sp * 0.6, sp * 0.45, -0.35, 0, Math.PI * 2);
      if (e.value === "whole" || e.value === "half") g.stroke(); else g.fill();
      if (e.stemDir) { const sx = cx + (e.stemDir > 0 ? sp * 0.55 : -sp * 0.55); g.beginPath(); g.moveTo(sx, cy); g.lineTo(sx, yS(e.stemTip)); g.stroke(); }
    }
  }

  _rest(e, cx, x, yS, s) {
    const g = this.g, L = this.lay, sp = L.space;
    let glyph, step = 4;
    if (e.wholeBar) { glyph = G.restWhole; step = 6; cx = x(e.start + e.dur / 2) - L.barOff * 0.5; }
    else if (e.value === "whole") { glyph = G.restWhole; step = 6; cx = x(e.start + e.dur / 2); }
    else if (e.value === "half") { glyph = G.restHalf; }
    else if (e.value === "quarter") glyph = G.restQuarter;
    else if (e.value === "eighth") glyph = G.rest8;
    else glyph = G.rest16;
    const past = e.start + e.dur <= s.pos;
    g.globalAlpha = past ? 0.4 : 0.85;
    g.fillStyle = COLORS.ink;
    const w = (e.value === "whole" || e.wholeBar ? 1.13 : e.value === "half" ? 1.13 : 1.0) * sp;
    g.fillText(glyph, cx - w / 2, this.lay.yBottom - step * sp * 0.5);
    if (e.dots) g.fillText(G.dot, cx + w / 2 + sp * 0.25, this.lay.yBottom - 5 * sp * 0.5);
    g.globalAlpha = 1;
  }

  _beam(beam, x, yS, items, pos, stemW, beamT, nhw) {
    const g = this.g, L = this.lay, sp = L.space;
    const ev = beam.events, d = beam.dir, n = ev.length;
    const gap = sp * 0.75;                                   // distance between beam levels
    const colorOf = e => { const it = items ? items[e.noteIndex] : null; return it && STATUS_COLOR[it.status] ? STATUS_COLOR[it.status] : COLORS.ink; };
    const alphaOf = e => { const it = items ? items[e.noteIndex] : null; return (!it || it.status === "pending") && e.start + e.dur <= pos ? 0.45 : 1; };
    const sx = e => { const left = x(e.start) - nhw / 2; return d > 0 ? left + nhw - stemW / 2 : left + stemW / 2; };
    const poly = (xa, ya, xb, yb, off, e) => {
      const o = d > 0 ? 1 : -1;                              // beams grow toward the noteheads
      const ya0 = ya + o * off, yb0 = yb + o * off;
      g.beginPath();
      g.moveTo(xa, d > 0 ? ya0 : ya0 - beamT); g.lineTo(xb, d > 0 ? yb0 : yb0 - beamT);
      g.lineTo(xb, d > 0 ? yb0 + beamT : yb0); g.lineTo(xa, d > 0 ? ya0 + beamT : ya0);
      g.closePath(); g.fill();
    };
    for (let i = 0; i < n; i++) {
      const a = ev[i], xa = sx(a), ya = yS(a.stemTip);
      g.fillStyle = colorOf(a); g.globalAlpha = alphaOf(a);
      if (i < n - 1) {
        const b = ev[i + 1], xb = sx(b), yb = yS(b.stemTip);
        poly(xa - stemW / 2, ya - (yb - ya) * (stemW / 2) / Math.max(1, xb - xa), xb + stemW / 2, yb + (yb - ya) * (stemW / 2) / Math.max(1, xb - xa), 0, a);
        if (a.flags >= 2 && b.flags >= 2) poly(xa - stemW / 2, ya, xb + stemW / 2, yb, gap, a);
      }
      if (a.flags >= 2) {
        const hasR = i < n - 1 && ev[i + 1].flags >= 2, hasL = i > 0 && ev[i - 1].flags >= 2;
        if (!hasR && !hasL) {
          const stub = sp * 1.1;
          const right = i === 0 || (i < n - 1 && !ev[i - 1].dots);
          const slope = i < n - 1 ? (yS(ev[i + 1].stemTip) - ya) / Math.max(1, sx(ev[i + 1]) - xa) : i > 0 ? (ya - yS(ev[i - 1].stemTip)) / Math.max(1, xa - sx(ev[i - 1])) : 0;
          if (right && i < n - 1) poly(xa - stemW / 2, ya, xa + stub, ya + slope * stub, gap, a);
          else poly(xa - stub, ya - slope * stub, xa + stemW / 2, ya, gap, a);
        }
      }
    }
    g.globalAlpha = 1;
  }

  _tie(a, b, x, yS) {
    if (b.type !== "note") return;
    const g = this.g, L = this.lay, sp = L.space;
    const dir = a.stemDir ?? (a.step >= 4 ? -1 : 1);
    const nwA = (a.value === "whole" ? NH_WHOLE : NH_W) * sp, nwB = (b.value === "whole" ? NH_WHOLE : NH_W) * sp;
    const x1 = x(a.start) + nwA / 2 + sp * 0.15, x2 = x(b.start) - nwB / 2 - sp * 0.15;
    if (x2 - x1 < sp * 0.5) return;
    const side = dir > 0 ? 1 : -1;                           // curve away from the stem
    const y0 = yS(a.step) + side * sp * 0.42;
    const bulge = clamp((x2 - x1) * 0.12, sp * 0.45, sp * 1.1) * side;
    const mx = (x1 + x2) / 2;
    g.beginPath(); g.moveTo(x1, y0);
    g.quadraticCurveTo(mx, y0 + bulge * 1.6, x2, y0);
    g.quadraticCurveTo(mx, y0 + bulge * 0.9, x1, y0);
    g.fill();
  }

  /** Live pitch: a coloured marker riding on the staff at the played pitch. */
  _live(s, x, yS) {
    const g = this.g, L = this.lay, sp = L.space, P = this.prep;
    const tr = s.trail;
    if (!tr || !tr.length) return;
    const stepAt = midi => {
      const r = Math.round(midi);
      return P.stepOf[clamp(r, 0, 127)] + (midi - r);       // fractional: sharp → a little above, flat → below
    };
    if (tr.length > 1) {
      g.lineWidth = Math.max(2, sp * 0.2); g.lineCap = "round"; g.globalAlpha = 0.6;
      for (let i = 1; i < tr.length; i++) {
        const a = tr[i - 1], b = tr[i];
        if (a.midi == null || b.midi == null || b.t - a.t > 0.12) continue;
        const ax = s.mode === "wait" ? L.nowX - (s.now - a.t) * (L.ppb / s.spb) : x(a.b);
        const bx = s.mode === "wait" ? L.nowX - (s.now - b.t) * (L.ppb / s.spb) : x(b.b);
        if (bx < L.header) continue;
        g.strokeStyle = COLORS[b.cls] ?? COLORS.textStrong;
        g.beginPath(); g.moveTo(ax, yS(stepAt(a.midi))); g.lineTo(bx, yS(stepAt(b.midi))); g.stroke();
      }
      g.globalAlpha = 1;
    }
    const head = tr[tr.length - 1];
    if (head && head.midi != null && s.now - head.t < 0.15) {
      const hy = yS(stepAt(head.midi));
      g.fillStyle = COLORS[head.cls] ?? COLORS.textStrong;
      g.beginPath(); g.arc(L.nowX, hy, Math.max(4, sp * 0.52), 0, Math.PI * 2); g.fill();
      g.strokeStyle = COLORS.bg; g.lineWidth = 2; g.stroke();
    }
  }

  _header(yS) {
    const g = this.g, L = this.lay, m = this.model, sp = L.space;
    g.fillStyle = COLORS.bg; g.fillRect(0, 0, L.header, this.h);
    const lw = Math.max(1, sp * 0.13);
    g.fillStyle = COLORS.staff;
    for (let i = 0; i < 5; i++) g.fillRect(0, Math.round(yS(i * 2) - lw / 2), L.header, lw);
    g.fillRect(0, yS(8), Math.max(1, sp * 0.16), yS(0) - yS(8));       // system line
    g.fillStyle = L.fade; g.fillRect(L.header, 0, sp * 1.6, this.h);
    // soft edge so notes visibly slide under the header
    g.fillStyle = COLORS.ink;
    if (!fontOk) {
      g.font = `600 ${sp * 1.6}px system-ui, sans-serif`; g.textAlign = "left"; g.textBaseline = "middle";
      g.fillText(`${m.timeSig.num}/${m.timeSig.den}`, L.clefX, yS(4));
      return;
    } g.font = `${4 * sp}px ${FONT}`; g.textAlign = "left"; g.textBaseline = "alphabetic";
    g.fillText(G.gClef, L.clefX, yS(2));
    let kx = L.keyX;
    for (const k of m.key.signature) {
      g.fillText(k.alter > 0 ? G.sharp : G.flat, kx, yS(k.step));
      kx += (k.alter > 0 ? 1.0 : 0.9) * sp + sp * 0.2;
    }
    const ts = m.timeSig;
    if (ts.symbol) g.fillText(ts.symbol === "C" ? G.commonTime : G.cutTime, L.tsX, yS(4));
    else {
      const drawNum = (n, step) => {
        const ds = digitsOf(n), w = ds.length * 1.88 * sp;
        let px = L.tsX + (L.tsW * sp - w) / 2;
        for (const d of ds) { g.fillText(String.fromCodePoint(G.digit0 + d), px, yS(step)); px += 1.88 * sp; }
      };
      drawNum(ts.num, 6); drawNum(ts.den, 2);
    }
  }
}
