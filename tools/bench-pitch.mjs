// Per-frame cost of the pitch detector. Budget for a low-end phone: < 4 ms/frame
// (48 kHz, fftSize 2048). Run: node tools/bench-pitch.mjs [--slowdown=4]
// `--slowdown` is the assumed phone-vs-this-machine factor (default 4).
import { detectPitch } from "../js/core/pitch.js";
import { midiToFreq } from "../js/core/music.js";

const SR = 48000, N = 2048, FRAMES = 3000;
const slowdown = Number((process.argv.find(a => a.startsWith("--slowdown=")) || "--slowdown=4").split("=")[1]);

function tone(freq) {
  const out = new Float32Array(N);
  for (let i = 0; i < N; i++) {
    const p = 2 * Math.PI * freq * i / SR;
    out[i] = 0.25 * (Math.sin(p) + 0.8 * Math.sin(2 * p) + 0.5 * Math.sin(3 * p) + 0.3 * Math.sin(4 * p));
  }
  return out;
}
let seed = 1; const rnd = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296) - 0.5;
const noise = Float32Array.from({ length: N }, () => rnd() * 0.3);

const cases = [["G3 (worst: longest lag)", tone(midiToFreq(55))], ["A4", tone(440)], ["E7", tone(midiToFreq(100))], ["white noise (no dip)", noise]];
let worst = 0;
for (const [name, buf] of cases) {
  for (let i = 0; i < 300; i++) detectPitch(buf, SR); // warm-up (JIT)
  let ms = Infinity; // best of 5 batches: robust against a busy machine
  for (let b = 0; b < 5; b++) {
    const t0 = performance.now();
    for (let i = 0; i < FRAMES / 5; i++) detectPitch(buf, SR);
    ms = Math.min(ms, (performance.now() - t0) / (FRAMES / 5));
  }
  worst = Math.max(worst, ms);
  console.log(`${name.padEnd(26)} ${ms.toFixed(3)} ms/frame   (x${slowdown} phone: ${(ms * slowdown).toFixed(2)} ms)`);
}
const ok = worst * slowdown < 4;
console.log(`worst ${worst.toFixed(3)} ms; projected ${(worst * slowdown).toFixed(2)} ms vs 4 ms budget: ${ok ? "OK" : "OVER BUDGET"}`);
process.exit(ok ? 0 : 1);
