// Per-note judging for the "Jouer" mode (tempo mode) and score aggregation.
// Pure functions: frames in, verdict out. Unit-tested in tests/session.test.js.
//
// A frame is { ts, freq, voiced }:
//   ts     seconds on the song timeline (already latency-compensated)
//   freq   stable pitch in Hz, or null
//   voiced whether the *raw* detector heard a pitched sound (false = a real gap,
//          even if the tracker bridged it — used to tell repeated notes apart)

import { centsFromMidi, A4_DEFAULT } from "../core/music.js";

export const TOLERANCES = {
  debutant: { id: "debutant", label: "Débutant", pass: 30, near: 60 },
  standard: { id: "standard", label: "Standard", pass: 20, near: 45 },
  exigeant: { id: "exigeant", label: "Exigeant", pass: 12, near: 35 },
};

export const POINTS = { perfect: 1, good: 0.85, off: 0.5, miss: 0 };

const median = arr => { const s = arr.slice().sort((a, b) => a - b); return s[Math.floor(s.length / 2)]; };
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const MAX_DT = 0.05;

/**
 * @param {{ts:number,freq:number|null,voiced:boolean}[]} frames sorted by ts
 * @param {{midi:number, s:number, e:number}} note  s/e in seconds
 * @param {{tol:{pass:number,near:number}, a4?:number, prev?:{midi:number,s:number,e:number}|null}} opts
 */
export function judgeNote(frames, note, { tol, a4 = A4_DEFAULT, prev = null }) {
  const dur = note.e - note.s;
  const lead = Math.min(0.12, dur * 0.25);   // allow a slightly early attack
  const trail = Math.min(0.08, dur * 0.2);
  const lo = note.s - lead, hi = note.e + trail;

  // A repeated pitch needs an audible gap (bow change) to count as a new note,
  // otherwise the previous note's sustain would be credited twice.
  let requireAfter = -Infinity;
  if (prev && Math.abs(prev.midi - note.midi) < 0.5) {
    const gapFrom = prev.s + 0.6 * (prev.e - prev.s), gapTo = note.s + 0.3 * dur;
    const gap = frames.find(f => f.ts >= gapFrom && f.ts <= gapTo && (!f.voiced || f.freq == null));
    if (gap) requireAfter = gap.ts; else requireAfter = Infinity;
  }

  let matched = 0, onset = null, runStart = null;
  const matchedFrames = [];
  const heard = new Map(); // rounded midi -> seconds
  let region = 0;
  for (let i = 0; i < frames.length; i++) {
    const f = frames[i];
    if (f.ts < lo || f.ts > hi) continue;
    region++;
    const next = frames[i + 1];
    const dt = Math.min(next ? next.ts - f.ts : 0.017, MAX_DT);
    if (!f.voiced || f.freq == null) { runStart = null; continue; }
    const cents = centsFromMidi(f.freq, note.midi, a4);
    const m = Math.round(note.midi + cents / 100);
    heard.set(m, (heard.get(m) || 0) + dt);
    if (Math.abs(cents) <= tol.near && f.ts >= requireAfter) {
      matched += dt;
      matchedFrames.push({ ts: f.ts, cents });
      if (runStart == null) runStart = f.ts;
      if (onset == null && f.ts - runStart >= 0.03) onset = runStart; // two+ consecutive matches
    } else {
      runStart = null;
    }
  }

  const needed = clamp(dur * 0.35, 0.06, 0.4);
  if (matched >= needed && matchedFrames.length) {
    const skip = (onset ?? matchedFrames[0].ts) + Math.min(0.12, dur * 0.3);
    const settled = matchedFrames.filter(m => m.ts >= skip);
    const cents = median((settled.length ? settled : matchedFrames).map(m => m.cents));
    const a = Math.abs(cents);
    return {
      result: a <= tol.pass * 0.5 ? "perfect" : a <= tol.pass ? "good" : "off",
      cents,
      timing: (onset ?? matchedFrames[0].ts) - note.s,
      playedMidi: note.midi,
      coverage: matched / dur,
    };
  }

  // Missed: report what was heard instead, if anything substantial.
  let playedMidi = null, best = 0;
  for (const [m, t] of heard) if (t > best) { best = t; playedMidi = m; }
  if (best < 0.05) playedMidi = null;
  return { result: "miss", cents: null, timing: null, playedMidi, coverage: matched / dur, silent: region === 0 || best < 0.05 };
}

/** Aggregate verdicts into the numbers shown on the recap screen. */
export function summarize(results, notes, { beatsPerBar = 4 } = {}) {
  const total = results.length;
  const counted = results.filter(r => r);
  const points = counted.reduce((s, r) => s + POINTS[r.result], 0);
  const accuracy = total ? Math.round((points / total) * 100) : 0;
  const hits = counted.filter(r => r.result !== "miss");
  const avgAbsCents = hits.length ? hits.reduce((s, r) => s + Math.abs(r.cents), 0) / hits.length : 0;
  const timed = hits.filter(r => r.timing != null);
  const avgTimingMs = timed.length ? (timed.reduce((s, r) => s + r.timing, 0) / timed.length) * 1000 : 0;
  const absTimingMs = timed.length ? (timed.reduce((s, r) => s + Math.abs(r.timing), 0) / timed.length) * 1000 : 0;
  const stars = accuracy >= 90 ? 3 : accuracy >= 75 ? 2 : accuracy >= 50 ? 1 : 0;

  const bars = new Map();
  counted.forEach((r, i) => {
    if (r.result !== "miss" && r.result !== "off") return;
    const bar = Math.floor(notes[i].start / beatsPerBar);
    bars.set(bar, (bars.get(bar) || 0) + 1);
  });
  const weakBars = [...bars.entries()].sort((a, b) => b[1] - a[1] || a[0] - b[0]).map(([bar]) => bar);

  return {
    total, accuracy, stars,
    perfect: counted.filter(r => r.result === "perfect").length,
    good: counted.filter(r => r.result === "good").length,
    off: counted.filter(r => r.result === "off").length,
    miss: counted.filter(r => r.result === "miss").length,
    avgAbsCents, avgTimingMs, absTimingMs, weakBars,
  };
}
