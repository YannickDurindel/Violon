import test from "node:test";
import assert from "node:assert/strict";
import { detectPitch, PitchTracker, rms } from "../js/core/pitch.js";
import { midiToFreq, centsBetween } from "../js/core/music.js";

// Deterministic PRNG so the tests are reproducible.
function prng(seed) { let s = seed >>> 0; return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296) - 0.5; }

/** Violin-like tone: sawtooth-ish harmonics where the 2nd can outweigh the fundamental. */
function violin(freq, sr, n, { noise = 0, vibrato = 0, harmonics = [1, 0.9, 0.6, 0.4, 0.3, 0.2], seed = 1 } = {}) {
  const rnd = prng(seed);
  const out = new Float32Array(n);
  let phase = 0;
  for (let i = 0; i < n; i++) {
    const t = i / sr;
    const f = freq * Math.pow(2, (vibrato * Math.sin(2 * Math.PI * 5.5 * t)) / 1200);
    phase += (2 * Math.PI * f) / sr;
    let v = 0;
    harmonics.forEach((a, k) => { v += a * Math.sin((k + 1) * phase); });
    out[i] = 0.25 * v + noise * rnd();
  }
  return out;
}

for (const sr of [44100, 48000]) {
  test(`YIN is within 5 cents across the violin range @${sr}Hz`, () => {
    for (let midi = 55; midi <= 100; midi += 3) {
      const f = midiToFreq(midi);
      const got = detectPitch(violin(f, sr, 2048), sr);
      assert.ok(got, `no pitch for midi ${midi}`);
      const cents = centsBetween(got.freq, f);
      assert.ok(Math.abs(cents) < 5, `midi ${midi}: ${cents.toFixed(2)}¢ off`);
      assert.ok(got.clarity > 0.8, `midi ${midi}: low clarity ${got.clarity}`);
    }
  });
}

test("no octave error when the 2nd harmonic dominates", () => {
  const f = midiToFreq(62); // D4
  const sig = violin(f, 44100, 2048, { harmonics: [0.4, 1, 0.5, 0.3] });
  const got = detectPitch(sig, 44100);
  assert.ok(Math.abs(centsBetween(got.freq, f)) < 8, `${got.freq}`);
});

test("robust to noise and vibrato", () => {
  const f = midiToFreq(76);
  const got = detectPitch(violin(f, 44100, 2048, { noise: 0.05, vibrato: 25 }), 44100);
  assert.ok(got);
  assert.ok(Math.abs(centsBetween(got.freq, f)) < 30);
});

test("silence and noise are not pitched", () => {
  assert.equal(rms(new Float32Array(2048)), 0);
  const rnd = prng(7);
  const noise = Float32Array.from({ length: 2048 }, () => rnd() * 0.2);
  const got = detectPitch(noise, 44100);
  assert.ok(got === null || got.clarity < 0.8);
});

test("tracker: gates quiet frames and smooths", () => {
  const t = new PitchTracker({ gate: 0.01 });
  assert.equal(t.update({ freq: 440, clarity: 0.95, rms: 0.001 }), null); // too quiet
  const out = [];
  for (const f of [440, 441, 439, 440, 440.5]) out.push(t.update({ freq: f, clarity: 0.95, rms: 0.1 }));
  assert.ok(out.every(x => x > 438 && x < 442));
});

test("tracker: a one-frame octave glitch is ignored, a sustained jump is accepted", () => {
  const t = new PitchTracker();
  for (let i = 0; i < 5; i++) t.update({ freq: 440, clarity: 0.95, rms: 0.1 });
  const glitch = t.update({ freq: 880, clarity: 0.95, rms: 0.1 });
  assert.ok(Math.abs(glitch - 440) < 2, "glitch must be held back");
  t.update({ freq: 440, clarity: 0.95, rms: 0.1 });
  let last;
  for (let i = 0; i < 8; i++) last = t.update({ freq: 880, clarity: 0.95, rms: 0.1 });
  assert.ok(Math.abs(last - 880) < 5, "a real jump must be followed");
});

test("tracker: bridges one dropped frame, then reports silence", () => {
  const t = new PitchTracker();
  for (let i = 0; i < 4; i++) t.update({ freq: 330, clarity: 0.9, rms: 0.1 });
  assert.ok(t.update({ freq: null, rms: 0.1 }) > 0);
  assert.equal(t.update({ freq: null, rms: 0.1 }), null);
});
