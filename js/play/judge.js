// Per-note judging for the "Jouer" mode (tempo mode) and score aggregation.
// Pure functions: frames in, verdict out. Unit-tested in tests/session.test.js
// and tests/judge.test.js.
//
// A frame is { ts, freq, voiced }:
//   ts     seconds on the song timeline (already latency-compensated)
//   freq   stable pitch in Hz, or null
//   voiced whether the *raw* detector heard a pitched sound (false = a real gap,
//          even if the tracker bridged it — used to tell repeated notes apart)
//
// JUDGING RULES (tempo mode)
//  1. Window. A note [s,e] is judged on frames in [s - lead, e + trail] with
//     lead = min(150 ms, 30 % of the note) and trail = min(120 ms, 30 % of the note):
//     a slightly early attack or a late/ringing release is not punished, and a late
//     onset still finds the rest of the note inside the window.
//  2. Match. A frame "matches" when its pitch is within `tol.near` cents of the
//     written note (any octave error or neighbouring note is far outside that).
//     Time spent on matching frames is `matched` (each frame is worth at most 50 ms).
//  3. Coverage. The note is "played" when matched >= 30 % of its length (at least
//     30 ms, at most 350 ms, never more than 60 % of the note). Bow gaps, a scoop at the start and
//     a late entrance therefore cost nothing as long as ~a third of the note is right.
//     Otherwise it is a MISS (and we report the pitch actually heard, if any).
//  4. Intonation. For a played note the verdict looks at the MEDIAN deviation of the
//     matched frames after the attack has settled (first min(120 ms, 30 %) ignored,
//     so scoops/slides don't count). The median also ignores vibrato, which swings
//     symmetrically around the centre of the note:
//        |median| <= pass/2 -> perfect (1 pt)   <= pass -> good (0.85)   else off (0.5)
//  5. Repeated pitch. Two identical notes in a row need a real silence (unvoiced frame
//     between 60 % of the previous note and 30 % into this one), otherwise the
//     previous note's sustain would be credited twice.
//  6. Timing is REPORTED (onset error, avg/abs ms) but does not change the points:
//     rhythm complaints belong in the recap text, not in a lower score.
//  7. Score = mean of points over the notes judged; stars 3/2/1 at 90/75/50 %.
//
// Tolerances (cents): pass = limit for "good", near = limit to be heard as that note.
// A semitone is 100 cents so even Débutant (near 65) never confuses neighbours.

import { centsFromMidi, A4_DEFAULT } from "../core/music.js";

export const TOLERANCES = {
  debutant: { id: "debutant", label: "Débutant", pass: 35, near: 65 },
  standard: { id: "standard", label: "Standard", pass: 25, near: 50 },
  exigeant: { id: "exigeant", label: "Exigeant", pass: 14, near: 38 },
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
  const lead = Math.min(0.15, dur * 0.3);    // allow a slightly early attack
  const trail = Math.min(0.12, dur * 0.3);   // ...and a late release / late onset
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
    // never negative (frames can be out of order around a lap wrap), never more than MAX_DT
    const dt = clamp(next ? next.ts - f.ts : 0.017, 0, MAX_DT);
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

  const needed = Math.min(clamp(dur * 0.3, 0.03, 0.35), dur * 0.6);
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
