import test from "node:test";
import assert from "node:assert/strict";
import { judgeNote, summarize, TOLERANCES } from "../js/play/judge.js";
import { midiToFreq } from "../js/core/music.js";

const note = { midi: 69, s: 1, e: 2 };
const frames = (fn, from = 0.5, to = 2.5) => {
  const out = [];
  for (let t = from; t < to; t += 1 / 60) { const f = fn(t); out.push({ ts: t, freq: f, voiced: f != null }); }
  return out;
};
const tol = TOLERANCES.standard;

test("vibrato (+-25 cents) around the right pitch is perfect/good, not off", () => {
  const f = frames(t => t >= 1 && t < 2 ? 440 * 2 ** ((25 * Math.sin(2 * Math.PI * 5.5 * t)) / 1200) : null);
  const r = judgeNote(f, note, { tol }).result;
  assert.ok(r === "perfect" || r === "good", r);
});

test("a scoop into the note is forgiven", () => {
  const f = frames(t => t >= 1 && t < 2 ? 440 * 2 ** ((-90 * Math.max(0, 1 - (t - 1) / 0.1)) / 1200) : null);
  assert.ok(["perfect", "good"].includes(judgeNote(f, note, { tol }).result));
});

test("late onset (150 ms) and an early release still count", () => {
  const f = frames(t => (t >= 1.15 && t < 1.95 ? 440 : null));
  assert.notEqual(judgeNote(f, note, { tol }).result, "miss");
});

test("wrong notes and out-of-tune notes are caught", () => {
  assert.equal(judgeNote(frames(t => t >= 1 && t < 2 ? midiToFreq(70) : null), note, { tol }).result, "miss");
  assert.equal(judgeNote(frames(t => t >= 1 && t < 2 ? 440 * 2 ** (80 / 1200) : null), note, { tol }).result, "miss");
  assert.equal(judgeNote(frames(t => t >= 1 && t < 2 ? 440 * 2 ** (40 / 1200) : null), note, { tol }).result, "off");
});

test("tolerance presets are ordered and never accept a semitone", () => {
  const { debutant, standard, exigeant } = TOLERANCES;
  assert.ok(debutant.pass > standard.pass && standard.pass > exigeant.pass);
  assert.ok(debutant.near > standard.near && standard.near > exigeant.near);
  for (const t of Object.values(TOLERANCES)) assert.ok(t.near < 70 && t.pass < t.near);
});

test("very short notes can be judged", () => {
  const n = { midi: 69, s: 1, e: 1.06 };
  const f = frames(t => t >= 1 && t < 1.06 ? 440 : null);
  assert.notEqual(judgeNote(f, n, { tol }).result, "miss");
});

test("out-of-order frames never give a negative dt", () => {
  const f = frames(t => (t >= 1 && t < 2 ? 440 : null));
  f.splice(30, 0, { ts: 0.2, freq: 440, voiced: true });
  const v = judgeNote(f, note, { tol });
  assert.ok(v.coverage >= 0 && v.coverage <= 1.2);
});

test("summarize: stars thresholds", () => {
  const mk = n => Array.from({ length: n }, () => ({ result: "perfect", cents: 0, timing: 0 }));
  const notes = Array.from({ length: 10 }, (_, i) => ({ start: i }));
  assert.equal(summarize(mk(10), notes).stars, 3);
  assert.equal(summarize([], []).stars, 0);
});
