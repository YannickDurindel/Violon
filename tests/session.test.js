import test from "node:test";
import assert from "node:assert/strict";
import { PlaySession } from "../js/play/session.js";
import { createVirtualPlayer } from "../js/play/virtual.js";
import { judgeNote, summarize, TOLERANCES } from "../js/play/judge.js";
import { parseMelody, normalizeSong } from "../js/play/song.js";
import { midiToFreq } from "../js/core/music.js";

const song = (txt, extra = {}) => normalizeSong({ id: "t", title: "t", bpm: 120, beatsPerBar: 4, ...parseMelody(txt), ...extra });
const FPS = 60;

/** Run a whole session against a virtual player with a fake clock. */
function run(sess, vp, { maxSeconds = 120, latency = 0, hook } = {}) {
  let now = 1000;
  sess.start(now);
  const end = now + maxSeconds;
  const events = [];
  const prev = sess.onEvent;
  sess.onEvent = e => { events.push(e); prev(e); };
  while (now < end && sess.state !== "finished") {
    now += 1 / FPS;
    hook?.(now, sess);
    const beat = sess.beatAt(now - latency);
    const f = vp ? vp.frameAt(beat, sess.spb) : { freq: null, voiced: false };
    sess.pushFrame({ t: now, ...f });
    sess.tick(now);
  }
  return { now, events };
}

const melody = "G4:1 A4:1 B4:1 C5:1 | D5:1 C5:1 B4:1 A4:1 | G4:4";

test("judgeNote: in tune, out of tune, wrong, silent", () => {
  const note = { midi: 69, s: 1, e: 2 };
  const tol = TOLERANCES.standard;
  const mk = (freq, from = 1, to = 2) => Array.from({ length: Math.round((to - from) * 60) }, (_, i) => ({ ts: from + i / 60, freq, voiced: true }));
  assert.equal(judgeNote(mk(440), note, { tol }).result, "perfect");
  assert.equal(judgeNote(mk(440 * 2 ** (15 / 1200)), note, { tol }).result, "good");
  assert.equal(judgeNote(mk(440 * 2 ** (35 / 1200)), note, { tol }).result, "off");
  const wrong = judgeNote(mk(midiToFreq(71)), note, { tol });
  assert.equal(wrong.result, "miss");
  assert.equal(wrong.playedMidi, 71);
  const silent = judgeNote([], note, { tol });
  assert.equal(silent.result, "miss"); assert.ok(silent.silent);
});

test("judgeNote: timing is the onset error", () => {
  const note = { midi: 69, s: 1, e: 2 };
  const frames = Array.from({ length: 50 }, (_, i) => ({ ts: 1.2 + i / 60, freq: 440, voiced: true }));
  const v = judgeNote(frames, note, { tol: TOLERANCES.standard });
  assert.ok(Math.abs(v.timing - 0.2) < 0.03, `timing ${v.timing}`);
});

test("judgeNote: a repeated pitch needs a gap to count twice", () => {
  const prev = { midi: 69, s: 0, e: 1 }, note = { midi: 69, s: 1, e: 2 };
  const sustained = Array.from({ length: 125 }, (_, i) => ({ ts: i / 60, freq: 440, voiced: true }));
  assert.equal(judgeNote(sustained, note, { tol: TOLERANCES.standard, prev }).result, "miss");
  const withGap = sustained.map(f => (f.ts > 0.98 && f.ts < 1.04 ? { ts: f.ts, freq: null, voiced: false } : f));
  assert.notEqual(judgeNote(withGap, note, { tol: TOLERANCES.standard, prev }).result, "miss");
});

test("tempo mode: a good player scores high and the session finishes", () => {
  const s = song(melody);
  const sess = new PlaySession({ song: s });
  const { events } = run(sess, createVirtualPlayer(s, { seed: 3, centsSigma: 5, timingSigma: 0.02 }));
  assert.equal(sess.state, "finished");
  const r = sess.result();
  assert.ok(r.accuracy >= 90, `accuracy ${r.accuracy}`);
  assert.equal(r.stars, 3);
  assert.equal(events.filter(e => e.type === "note").length, s.notes.length);
  assert.ok(events.some(e => e.type === "finish"));
});

test("tempo mode: silence scores zero, a sloppy player scores in between", () => {
  const s = song(melody);
  const silent = new PlaySession({ song: s });
  run(silent, null);
  assert.equal(silent.result().accuracy, 0);
  assert.equal(silent.result().stars, 0);

  const sloppy = new PlaySession({ song: s });
  run(sloppy, createVirtualPlayer(s, { seed: 9, centsSigma: 28, missRate: 0.25, wrongRate: 0.1 }));
  const a = sloppy.result().accuracy;
  assert.ok(a > 10 && a < 85, `accuracy ${a}`);
});

test("tempo mode: latency compensation lines the frames up", () => {
  const s = song(melody);
  const lat = 0.15;
  const withComp = new PlaySession({ song: s, latency: lat });
  run(withComp, createVirtualPlayer(s, { seed: 2, centsSigma: 4, timingSigma: 0.01 }), { latency: lat });
  const without = new PlaySession({ song: s, latency: 0 });
  run(without, createVirtualPlayer(s, { seed: 2, centsSigma: 4, timingSigma: 0.01 }), { latency: lat });
  assert.ok(Math.abs(withComp.result().avgTimingMs) < 40, `${withComp.result().avgTimingMs}`);
  assert.ok(without.result().avgTimingMs > 100, `${without.result().avgTimingMs}`);
});

test("tempo mode: count-in comes first and metronome beats are announced", () => {
  const s = song("A4:1 A4:1 A4:2");
  const sess = new PlaySession({ song: s });
  const { events } = run(sess, createVirtualPlayer(s));
  const beats = events.filter(e => e.type === "beat");
  assert.ok(beats.length >= 8, `${beats.length} beats`);
  assert.equal(beats.filter(e => e.countIn).length, 4);
  assert.ok(beats[0].accent);
  assert.ok(events.findIndex(e => e.type === "go") < events.findIndex(e => e.type === "note"));
});

test("repeated notes are each judged (bow-change gaps)", () => {
  const s = song("G4:1 G4:1 G4:1 G4:1");
  const sess = new PlaySession({ song: s });
  run(sess, createVirtualPlayer(s, { seed: 4, centsSigma: 3, timingSigma: 0.01 }));
  assert.ok(sess.result().accuracy >= 90, `accuracy ${sess.result().accuracy}`);
});

test("wait mode: stops at each note until played, then finishes", () => {
  const s = song(melody);
  const sess = new PlaySession({ song: s, mode: "wait" });
  let waited = false;
  run(sess, createVirtualPlayer(s, { seed: 5, centsSigma: 4, timingSigma: 0 }), { hook: (now, ss) => { if (ss.state === "waiting") waited = true; } });
  assert.equal(sess.state, "finished");
  assert.equal(sess.result().total, s.notes.length);
  assert.ok(sess.result().accuracy >= 85, `${sess.result().accuracy}`);
});

test("wait mode: never advances while silent, skip() moves on", () => {
  const s = song("C5:1 D5:1");
  const sess = new PlaySession({ song: s, mode: "wait" });
  let now = 50;
  sess.start(now);
  for (let i = 0; i < 300; i++) { now += 1 / FPS; sess.pushFrame({ t: now, freq: null, voiced: false }); sess.tick(now); }
  assert.equal(sess.state, "waiting");
  assert.equal(sess.cursor, 0);
  sess.skip(now);
  assert.equal(sess.cursor, 1);
  sess.skip(now);
  assert.equal(sess.state, "finished");
  assert.equal(sess.result().miss, 2);
});

test("wait mode: a wrong note does not advance", () => {
  const s = song("C5:1 D5:1");
  const sess = new PlaySession({ song: s, mode: "wait" });
  let now = 10;
  sess.start(now);
  for (let i = 0; i < 200; i++) { now += 1 / FPS; sess.pushFrame({ t: now, freq: midiToFreq(64), voiced: true }); sess.tick(now); }
  assert.equal(sess.cursor, 0);
});

test("pause freezes the position, resume continues", () => {
  const s = song(melody);
  const sess = new PlaySession({ song: s });
  let now = 0;
  sess.start(now);
  for (let i = 0; i < 180; i++) { now += 1 / FPS; sess.tick(now); }
  const p1 = sess.position(now);
  sess.pause(now);
  now += 5;
  assert.ok(Math.abs(sess.position(now) - p1) < 1e-9);
  sess.resume(now);
  now += 1;
  assert.ok(sess.position(now) > p1 + 1.5);
});

test("loop: repeats the chosen bars and reports laps until stopped", () => {
  const s = song(melody);
  const sess = new PlaySession({ song: s, section: { fromBar: 1, toBar: 1, repeat: true } });
  const vp = createVirtualPlayer(s, { seed: 6, centsSigma: 4, timingSigma: 0.01 });
  const { events } = run(sess, vp, { maxSeconds: 25 });
  assert.ok(events.filter(e => e.type === "lap").length >= 2);
  assert.equal(sess.range.length, 4);
  sess.stop(100);
  assert.ok(sess.result().laps >= 2);
});

test("summarize: weak bars are those with misses", () => {
  const notes = [{ start: 0 }, { start: 4 }, { start: 8 }];
  const res = [{ result: "perfect", cents: 1, timing: 0 }, { result: "miss", cents: null }, { result: "off", cents: 30, timing: 0.05 }];
  const sum = summarize(res, notes, { beatsPerBar: 4 });
  assert.deepEqual(sum.weakBars, [1, 2]);
  assert.equal(sum.miss, 1);
  assert.equal(sum.accuracy, Math.round(((1 + 0 + 0.5) / 3) * 100));
});

test("section: plays only the chosen bars once, then finishes", () => {
  const s = song(melody);
  const sess = new PlaySession({ song: s, section: { fromBar: 1, toBar: 1 } });
  run(sess, createVirtualPlayer(s, { seed: 8, centsSigma: 4, timingSigma: 0.01 }));
  assert.equal(sess.state, "finished");
  assert.equal(sess.result().total, 4);
  assert.ok(sess.result().accuracy >= 85);
});

test("section in wait mode starts at the section, not at the beginning", () => {
  const s = song(melody);
  const sess = new PlaySession({ song: s, mode: "wait", section: { fromBar: 2, toBar: 2 } });
  run(sess, createVirtualPlayer(s, { seed: 8, centsSigma: 4, timingSigma: 0 }));
  assert.equal(sess.state, "finished");
  assert.equal(sess.result().total, 1);
});

test("stopping early scores only the notes already played through", () => {
  const s = song(melody);
  const sess = new PlaySession({ song: s });
  const vp = createVirtualPlayer(s, { seed: 3, centsSigma: 4, timingSigma: 0.01 });
  let now = 500; sess.start(now);
  while (sess.position(now) < 6) { now += 1 / FPS; const f = vp.frameAt(sess.beatAt(now), sess.spb); sess.pushFrame({ t: now, ...f }); sess.tick(now); }
  const r = sess.stop(now);
  assert.ok(r.total >= 4 && r.total < s.notes.length, `total ${r.total}`);
  assert.ok(r.accuracy >= 80, `accuracy ${r.accuracy}`);
  assert.equal(sess.state, "finished");
});
