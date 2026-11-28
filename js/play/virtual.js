// A "virtual violinist": produces pitch frames as if someone were playing a song,
// with controllable imperfections. Used for the demo mode (so people can try the
// feature without a violin) and by the automated tests. Fully deterministic.

import { midiToFreq } from "../core/music.js";

function prng(seed) {
  let s = seed >>> 0;
  return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; };
}
function gauss(rnd) { // Box–Muller
  const u = Math.max(rnd(), 1e-9), v = rnd();
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
}

/** Ready-made skill levels, from best to worst (used by the demo and by the tests). */
export const SKILLS = {
  expert:   { centsSigma: 4,  timingSigma: 0.015, missRate: 0,    wrongRate: 0,    vibrato: 12, gap: 0.04 },
  average:  { centsSigma: 12, timingSigma: 0.05,  missRate: 0.04, wrongRate: 0.04, vibrato: 15, gap: 0.05 },
  beginner: { centsSigma: 28, timingSigma: 0.09,  missRate: 0.2,  wrongRate: 0.15, vibrato: 0,  gap: 0.07 },
  wrong:    { centsSigma: 6,  timingSigma: 0.03,  missRate: 0,    wrongRate: 1,    vibrato: 8,  gap: 0.045 },
  silent:   { centsSigma: 0,  timingSigma: 0,     missRate: 1,    wrongRate: 0,    vibrato: 0,  gap: 0.045 },
};

/**
 * @param {object} song
 * @param {{seed?:number, centsSigma?:number, timingSigma?:number, missRate?:number,
 *          wrongRate?:number, vibrato?:number, gap?:number}} [o]
 *   centsSigma  std-dev of each note's tuning error (¢)
 *   timingSigma std-dev of each note's entrance error (seconds)
 *   missRate    probability a note is simply not played
 *   wrongRate   probability a note is played a semitone or tone off
 *   vibrato     vibrato depth in cents (0 = none)
 *   gap         seconds of silence at the end of each note (bow change)
 */
export function createVirtualPlayer(song, o = {}) {
  if (typeof o === "string") o = SKILLS[o] ?? {};
  else if (o.skill) o = { ...SKILLS[o.skill], ...o };
  const { seed = 1, centsSigma = 6, timingSigma = 0.03, missRate = 0, wrongRate = 0, vibrato = 10, gap: gapOpt = 0.045 } = o;
  const rnd = prng(seed);
  const plan = song.notes.map(n => {
    const detune = gauss(rnd) * centsSigma;
    const delay = Math.max(-0.1, Math.min(0.12, gauss(rnd) * timingSigma));
    const miss = rnd() < missRate;
    const wrong = !miss && rnd() < wrongRate ? (rnd() < 0.5 ? 1 : 2) * (rnd() < 0.5 ? -1 : 1) : 0;
    return { n, detune, delay, miss, wrong };
  });

  return {
    /**
     * Frame for the song at beat position `beat`.
     * @param {number} beat
     * @param {number} spb   seconds per beat at the current speed
     */
    frameAt(beat, spb) {
      for (const p of plan) {
        // a bow-change gap never swallows a short note (keep at least 60 % of it)
        const gap = Math.min(gapOpt, p.n.dur * spb * 0.4);
        const start = p.n.start + p.delay / spb;
        const end = p.n.start + p.n.dur - gap / spb;
        if (beat < start) break;
        if (beat >= end) continue;
        if (p.miss) return { freq: null, voiced: false };
        const secIn = (beat - start) * spb;
        const vib = secIn > 0.25 ? vibrato * Math.sin(2 * Math.PI * 5.5 * secIn) : 0;
        const freq = midiToFreq(p.n.midi + p.wrong) * Math.pow(2, (p.detune + vib) / 1200);
        return { freq, voiced: true };
      }
      return { freq: null, voiced: false };
    },
  };
}
