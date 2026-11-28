import test from "node:test";
import assert from "node:assert/strict";
import { PlaySession } from "../js/play/session.js";
import { createVirtualPlayer } from "../js/play/virtual.js";
import { parseMelody, normalizeSong } from "../js/play/song.js";
import { midiToFreq } from "../js/core/music.js";

const song = txt => normalizeSong({ id: "t", title: "t", bpm: 120, beatsPerBar: 4, ...parseMelody(txt) });
const FPS = 60;

function run(sess, vp, { maxSeconds = 120, latency = 0 } = {}) {
  let now = 1000;
  sess.start(now);
  const end = now + maxSeconds;
  const events = [];
  const prev = sess.onEvent;
  sess.onEvent = e => { events.push(e); prev(e); };
  while (now < end && sess.state !== "finished") {
    now += 1 / FPS;
    const f = vp ? vp.frameAt(sess.beatAt(now - latency), sess.spb) : { freq: null, voiced: false };
    sess.pushFrame({ t: now, ...f });
    sess.tick(now);
  }
  return { now, events };
}

const longSong = song("G4:1 A4:1 B4:1 C5:1 | D5:1 C5:1 B4:1 A4:1 | G4:1 A4:1 B4:1 C5:1 | D5:2 G4:2");
const skill = (name, seed = 11) => createVirtualPlayer(longSong, { skill: name, seed });
const play = (name, seed) => { const s = new PlaySession({ song: longSong }); run(s, skill(name, seed)); return s.result(); };

test("skill levels: monotonic scores and sane stars", () => {
  const r = Object.fromEntries(["expert", "average", "beginner", "wrong", "silent"].map(k => [k, play(k)]));
  assert.ok(r.expert.accuracy >= 92 && r.expert.stars === 3, JSON.stringify(r.expert));
  assert.ok(r.average.accuracy >= 70, `average ${r.average.accuracy}`);
  assert.ok(r.expert.accuracy >= r.average.accuracy);
  assert.ok(r.average.accuracy > r.beginner.accuracy, `${r.average.accuracy} > ${r.beginner.accuracy}`);
  assert.ok(r.beginner.accuracy > r.silent.accuracy);
  assert.ok(r.wrong.accuracy <= 15 && r.wrong.stars === 0, `wrong ${r.wrong.accuracy}`);
  assert.equal(r.silent.accuracy, 0);
  assert.ok(r.expert.stars >= r.average.stars && r.average.stars >= r.beginner.stars);
});

test("scores are monotonic across several seeds", () => {
  for (const seed of [1, 2, 3, 4, 5]) {
    assert.ok(play("expert", seed).accuracy > play("beginner", seed).accuracy, `seed ${seed}`);
    assert.ok(play("beginner", seed).accuracy > play("silent", seed).accuracy, `seed ${seed}`);
  }
});

test("a competent player is not penalised by vibrato, late onsets and bow gaps", () => {
  const s = new PlaySession({ song: longSong });
  run(s, createVirtualPlayer(longSong, { seed: 7, centsSigma: 8, timingSigma: 0.07, vibrato: 25, gap: 0.08 }));
  assert.ok(s.result().accuracy >= 85, `accuracy ${s.result().accuracy}`);
});

test("extreme speeds 30 % to 120 % finish with sane results", () => {
  for (const speed of [0.3, 0.5, 1, 1.2]) {
    const s = new PlaySession({ song: longSong, speed });
    run(s, createVirtualPlayer(longSong, { skill: "expert", seed: 2 }), { maxSeconds: 200 });
    assert.equal(s.state, "finished", `speed ${speed}`);
    assert.ok(s.result().accuracy >= 85, `speed ${speed}: ${s.result().accuracy}`);
    assert.equal(s.result().speed, speed);
  }
});

test("latency from 0 to 400 ms is compensated", () => {
  for (const lat of [0, 0.1, 0.25, 0.4]) {
    const s = new PlaySession({ song: longSong, latency: lat });
    run(s, createVirtualPlayer(longSong, { skill: "expert", seed: 5 }), { latency: lat });
    assert.ok(s.result().accuracy >= 90, `latency ${lat}: ${s.result().accuracy}`);
  }
});

test("very short and very long notes", () => {
  const fast = song("G4:0.25 A4:0.25 B4:0.25 C5:0.25 D5:0.25 C5:0.25 B4:0.25 A4:0.25 G4:8");
  const s = new PlaySession({ song: fast, speed: 1.2 });
  run(s, createVirtualPlayer(fast, { skill: "expert", seed: 1 }));
  assert.equal(s.state, "finished");
  assert.ok(s.result().accuracy >= 85, `${s.result().accuracy}`);
});

test("two identical notes: gap = two notes, no gap = one", () => {
  const s2 = song("G4:1 G4:1 C5:2");
  const gapped = new PlaySession({ song: s2 });
  run(gapped, createVirtualPlayer(s2, { seed: 3, centsSigma: 2, timingSigma: 0, gap: 0.06 }));
  assert.notEqual(gapped.notesReport()[1].status, "miss");
  const slurred = new PlaySession({ song: s2 });
  run(slurred, createVirtualPlayer(s2, { seed: 3, centsSigma: 2, timingSigma: 0, gap: 0 }));
  assert.equal(slurred.notesReport()[1].status, "miss");
});

test("tempo mode survives large timing jitter", () => {
  const s = new PlaySession({ song: longSong });
  run(s, createVirtualPlayer(longSong, { seed: 8, timingSigma: 0.5, centsSigma: 5 }));
  assert.equal(s.state, "finished");
  assert.ok(s.result().accuracy >= 0 && s.result().accuracy <= 100);
});

test("looped session stopped early keeps the completed laps", () => {
  const sess = new PlaySession({ song: longSong, section: { fromBar: 1, toBar: 1, repeat: true } });
  const events = [];
  sess.onEvent = e => events.push(e);
  let now = 100; sess.start(now);
  const vp = createVirtualPlayer(longSong, { skill: "expert", seed: 4 });
  const step = () => { now += 1 / FPS; sess.pushFrame({ t: now, ...vp.frameAt(sess.beatAt(now), sess.spb) }); sess.tick(now); };
  while (events.filter(e => e.type === "lap").length < 2) step();
  for (let i = 0; i < 100; i++) step();
  const r = sess.stop(now);
  assert.equal(r.completedLaps, 2);
  assert.equal(r.laps, 2);
  assert.equal(r.total, 4, "describes a complete lap, not the partial one");
  assert.ok(r.accuracy >= 85);
  assert.ok(r.bestLap >= r.accuracy);
  assert.equal(r.fractionOfSectionPlayed, 1);
  assert.ok(r.notesJudged >= 8);
  assert.equal(r.recordable, true);
});

test("result flags trivial runs as not recordable", () => {
  const sess = new PlaySession({ song: longSong });
  const vp = createVirtualPlayer(longSong, { skill: "expert", seed: 1 });
  let now = 10; sess.start(now);
  while (sess.position(now) < 3) { now += 1 / FPS; sess.pushFrame({ t: now, ...vp.frameAt(sess.beatAt(now), sess.spb) }); sess.tick(now); }
  const r = sess.stop(now);
  assert.ok(r.fractionOfSectionPlayed < 0.5);
  assert.equal(r.recordable, false);
  assert.equal(r.partial, true);
  assert.equal(r.notesInSection, longSong.notes.length);
});

test("frames stay ordered around a lap wrap with latency", () => {
  const sess = new PlaySession({ song: longSong, latency: 0.3, section: { fromBar: 0, toBar: 0, repeat: true } });
  run(sess, createVirtualPlayer(longSong, { skill: "expert", seed: 1 }), { maxSeconds: 20, latency: 0.3 });
  for (let i = 1; i < sess.frames.length; i++) assert.ok(sess.frames[i].ts >= sess.frames[i - 1].ts);
  assert.ok(sess.laps.length >= 2);
  assert.ok(sess.laps.every(l => l.accuracy >= 85), JSON.stringify(sess.laps.map(l => l.accuracy)));
});

test("wait mode honours repeat (loops the section)", () => {
  const sess = new PlaySession({ song: longSong, mode: "wait", section: { fromBar: 0, toBar: 0, repeat: true } });
  const { events } = run(sess, createVirtualPlayer(longSong, { seed: 5, centsSigma: 4, timingSigma: 0 }), { maxSeconds: 30 });
  assert.ok(events.filter(e => e.type === "lap").length >= 2, "laps");
  assert.notEqual(sess.state, "finished");
  assert.ok(sess.stop(1e6).completedLaps >= 2);
});

test("wait mode: resuming after a note does not jump ahead by the latency", () => {
  const s = song("C5:1 D5:1");
  const sess = new PlaySession({ song: s, mode: "wait", latency: 0.3 });
  let now = 10; sess.start(now);
  for (let i = 0; i < 60; i++) { now += 1 / FPS; sess.tick(now); }
  assert.equal(sess.state, "waiting");
  let advancedAt = null;
  for (let i = 0; i < 60 && advancedAt == null; i++) {
    now += 1 / FPS; sess.pushFrame({ t: now, freq: midiToFreq(72), voiced: true }); sess.tick(now);
    if (sess.cursor === 1) advancedAt = now;
  }
  assert.ok(advancedAt, "advanced");
  assert.equal(sess.state, "playing");
  assert.ok(sess.position(advancedAt) <= s.notes[1].start * 0 + 0.02, `${sess.position(advancedAt)}`);
});

test("section edge cases: partial last bar, single bar", () => {
  const partial = song("G4:1 A4:1 B4:1 C5:1 | D5:1 C5:1");
  assert.equal(partial.totalBeats, 6);
  const sess = new PlaySession({ song: partial, section: { fromBar: 1, toBar: 5 } });
  assert.equal(sess.loop.fromBeat, 4);
  assert.equal(sess.endBeat, 6);
  run(sess, createVirtualPlayer(partial, { skill: "expert", seed: 1 }));
  assert.equal(sess.state, "finished");
  assert.equal(sess.result().total, 2);
  assert.equal(new PlaySession({ song: partial, section: { fromBar: 0, toBar: 0 } }).range.length, 4);
});

test("pause/resume during count-in and while waiting", () => {
  const s = song("C5:1 D5:1");
  const a = new PlaySession({ song: s });
  let now = 0; a.start(now);
  now += 0.7; a.tick(now);
  assert.equal(a.state, "countin");
  const p = a.position(now);
  a.pause(now); now += 10; a.tick(now);
  assert.ok(Math.abs(a.position(now) - p) < 1e-9);
  a.resume(now);
  assert.equal(a.state, "countin");
  for (let i = 0; i < 300; i++) { now += 1 / FPS; a.tick(now); }
  assert.ok(a.state === "playing" || a.state === "finished");

  const w = new PlaySession({ song: s, mode: "wait" });
  now = 0; w.start(now);
  for (let i = 0; i < 90; i++) { now += 1 / FPS; w.tick(now); }
  assert.equal(w.state, "waiting");
  w.pause(now); now += 5; w.resume(now);
  assert.equal(w.state, "waiting");
  assert.equal(w.cursor, 0);
});
