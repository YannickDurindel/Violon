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

// ---- real-world-like signals ----
const SR = 48000;
const mix = (...sigs) => { const o = new Float32Array(sigs[0].length); for (const s of sigs) for (let i = 0; i < o.length; i++) o[i] += s[i]; return o; };

test("extreme notes: G3 and E7 stay accurate at 48 kHz", () => {
  for (const midi of [55, 56, 100, 99]) {
    const f = midiToFreq(midi);
    const got = detectPitch(violin(f, SR, 2048), SR);
    assert.ok(got, `midi ${midi}`);
    assert.ok(Math.abs(centsBetween(got.freq, f)) < 5, `midi ${midi}: ${centsBetween(got.freq, f).toFixed(2)}¢`);
  }
});

test("clean tones across the range are within 5 cents at half-semitone steps", () => {
  for (let midi = 55; midi <= 100; midi += 0.5) {
    const f = midiToFreq(midi);
    const got = detectPitch(violin(f, SR, 2048), SR);
    assert.ok(got, `midi ${midi}`);
    assert.ok(Math.abs(centsBetween(got.freq, f)) < 5, `midi ${midi}: ${centsBetween(got.freq, f).toFixed(2)}¢`);
  }
});

test("DC offset and mains hum do not move the pitch", () => {
  const f = midiToFreq(69);
  const sig = violin(f, SR, 2048);
  for (let i = 0; i < sig.length; i++) sig[i] += 0.15 + 0.05 * Math.sin(2 * Math.PI * 50 * i / SR);
  const got = detectPitch(sig, SR);
  assert.ok(got && Math.abs(centsBetween(got.freq, f)) < 6);
});

test("fundamental almost absent (only harmonics 2-4): no octave-up error on low notes", () => {
  for (const midi of [55, 59, 62]) {
    const f = midiToFreq(midi);
    const got = detectPitch(violin(f, SR, 2048, { harmonics: [0.03, 1, 0.8, 0.5] }), SR);
    assert.ok(got, `midi ${midi}`);
    assert.ok(Math.abs(centsBetween(got.freq, f)) < 15, `midi ${midi}: got ${got.freq}`);
  }
});

test("deep vibrato (±40 cents) and a slow slide stay near the true pitch", () => {
  const f = midiToFreq(74);
  const got = detectPitch(violin(f, SR, 2048, { vibrato: 40 }), SR);
  assert.ok(got && Math.abs(centsBetween(got.freq, f)) < 45);
  // slide up a whole tone over 2048 samples
  const sig = new Float32Array(2048); let ph = 0;
  for (let i = 0; i < 2048; i++) { ph += 2 * Math.PI * midiToFreq(69 + 2 * i / 2048) / SR; sig[i] = 0.3 * (Math.sin(ph) + 0.5 * Math.sin(2 * ph)); }
  const s = detectPitch(sig, SR);
  assert.ok(s && s.freq > midiToFreq(69) && s.freq < midiToFreq(71));
});

test("bow scratch: a noise burst over a tone gives the tone or nothing, never a wild value", () => {
  const f = midiToFreq(72), rnd = prng(3);
  const sig = violin(f, SR, 2048);
  for (let i = 700; i < 1100; i++) sig[i] += 0.5 * rnd();
  const got = detectPitch(sig, SR);
  if (got) assert.ok(Math.abs(centsBetween(got.freq, f)) < 40 || got.clarity < 0.8);
  // pure scratch (broadband noise + a click) is not pitched
  const s2 = Float32Array.from({ length: 2048 }, () => 0.4 * rnd()); s2[1000] = 1;
  const g2 = detectPitch(s2, SR);
  assert.ok(g2 === null || g2.clarity < 0.8);
});

test("double stops (a fifth, a sixth) do not crash and never return an out-of-range or sub-octave value", () => {
  for (const [a, b] of [[55, 62], [64, 71], [60, 69], [57, 64], [67, 76]]) {
    const sig = mix(violin(midiToFreq(a), SR, 2048), violin(midiToFreq(b), SR, 2048));
    const got = detectPitch(sig, SR);
    if (got) {
      assert.ok(got.freq >= 180 && got.freq <= 3000);
      assert.ok(got.freq > midiToFreq(a) * 0.9, `${a}+${b}: sub-octave ${got.freq}`);
      assert.ok(Number.isFinite(got.clarity));
    }
  }
});

test("degenerate inputs never throw", () => {
  assert.equal(detectPitch(new Float32Array(0), SR), null);
  assert.equal(detectPitch(new Float32Array(10), SR), null);
  assert.equal(detectPitch(new Float32Array(2048), SR), null);
  assert.equal(detectPitch(new Float32Array(2048).fill(0.5), SR), null);
  assert.equal(detectPitch(new Float32Array(2048).fill(NaN), SR), null);
  assert.equal(detectPitch(violin(440, SR, 2048), 0), null);
  const clipped = violin(440, SR, 2048).map(v => Math.max(-1, Math.min(1, v * 20)));
  const got = detectPitch(clipped, SR);
  assert.ok(got && Math.abs(centsBetween(got.freq, 440)) < 8);
});

test("works at 32 kHz and 22.05 kHz (no decimation path)", () => {
  for (const sr of [22050, 24000, 32000]) {
    const got = detectPitch(violin(440, sr, 2048), sr);
    assert.ok(got && Math.abs(centsBetween(got.freq, 440)) < 6, `${sr}`);
  }
});

test("tracker: a wild leap needs two agreeing frames, a legit leap is followed", () => {
  const t = new PitchTracker();
  for (let i = 0; i < 5; i++) t.update({ freq: 294, clarity: 0.95, rms: 0.1 });
  const g = t.update({ freq: 1500, clarity: 0.9, rms: 0.1 });
  assert.ok(Math.abs(g - 294) < 3, "one outlier frame is held back");
  t.update({ freq: 294, clarity: 0.95, rms: 0.1 });
  let last;
  for (let i = 0; i < 4; i++) last = t.update({ freq: 440, clarity: 0.95, rms: 0.1 });
  assert.ok(Math.abs(last - 440) < 5, "a real fifth up is followed");
});

test("tracker: NaN / Infinity frames are treated as silence", () => {
  const t = new PitchTracker();
  for (let i = 0; i < 4; i++) t.update({ freq: 330, clarity: 0.9, rms: 0.1 });
  assert.doesNotThrow(() => { t.update({ freq: NaN, clarity: 0.9, rms: 0.1 }); t.update({ freq: Infinity, clarity: 0.9, rms: 0.1 }); });
  assert.equal(t.update({ freq: NaN, clarity: 0.9, rms: 0.1 }), null);
});
