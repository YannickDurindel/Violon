import test from "node:test";
import assert from "node:assert/strict";
import { captureMedian, StableNoteDetector, classifyCents, computeStats } from "../js/core/detect.js";

test("captureMedian needs enough readings", () => {
  assert.equal(captureMedian([440, 441, 442]), null);
  assert.equal(captureMedian([440, 450, 441, 442, 439, 440, 460]), 441);
});

test("StableNoteDetector fires once on a held matching note, then cools down", () => {
  const d = new StableNoteDetector();
  const target = 440;
  let fired = 0;
  for (let i = 0; i < 30; i++) if (d.push(440 + (i % 2) * 0.1, target)) fired++;
  assert.equal(fired, 1);
});

test("a steady WRONG note never fires", () => {
  const d = new StableNoteDetector();
  let fired = 0;
  for (let i = 0; i < 40; i++) if (d.push(523.25, 440)) fired++; // C5 while waiting for A4
  assert.equal(fired, 0);
});

test("unstable pitch (a glide) does not fire", () => {
  const d = new StableNoteDetector();
  let fired = 0;
  for (let i = 0; i < 40; i++) if (d.push(440 * Math.pow(2, (i * 4) / 1200), 440)) fired++;
  assert.equal(fired, 0);
});

test("silence between notes keeps the cooldown, a new pitch re-arms", () => {
  const d = new StableNoteDetector();
  for (let i = 0; i < 12; i++) d.push(440, 440); // fires
  for (let i = 0; i < 3; i++) assert.equal(d.push(null, 494), null); // bow lift
  // the decaying tail of the old note must not fire for the new target
  for (let i = 0; i < 12; i++) assert.equal(d.push(440, 494), null);
  // the new note, once played, fires
  let fired = 0;
  for (let i = 0; i < 12; i++) if (d.push(493.9, 494)) fired++;
  assert.equal(fired, 1);
});

test("classifyCents and stats", () => {
  assert.equal(classifyCents(5), "good");
  assert.equal(classifyCents(-30), "near");
  assert.equal(classifyCents(80), "bad");
  const s = computeStats([{ pass: true, cents: 4 }, { pass: false, cents: -20 }]);
  assert.deepEqual([s.total, s.passCount, s.pct, s.avgAbsCents], [2, 1, 50, 12]);
  assert.equal(computeStats([]).pct, 0);
});
