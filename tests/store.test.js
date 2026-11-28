import test from "node:test";
import assert from "node:assert/strict";
import { createStore, memoryStorage, computeStats, DEFAULT_SETTINGS } from "../js/core/store.js";

const DAY = 86400000;
const at = (y, m, d, h = 12) => new Date(y, m - 1, d, h).getTime();

test("defaults, persistence and corrupted data", () => {
  const storage = memoryStorage();
  const a = createStore({ storage });
  assert.deepEqual(a.settings, DEFAULT_SETTINGS);
  a.updateSettings({ a4: 442 });
  assert.equal(createStore({ storage }).settings.a4, 442);
  storage.setItem("violon.data", "{not json");
  assert.deepEqual(createStore({ storage }).settings, DEFAULT_SETTINGS);
});

test("storage failures never throw", () => {
  const broken = { getItem: () => { throw new Error("x"); }, setItem: () => { throw new Error("quota"); }, removeItem() {} };
  const s = createStore({ storage: broken });
  s.updateSettings({ a4: 441 });
  assert.equal(s.settings.a4, 441);
  assert.equal(s.persistFailed, true);
});

test("streak counts consecutive days, tolerates 'not yet today'", () => {
  const now = at(2026, 11, 28);
  const sess = d => ({ ts: now - d * DAY, durationSec: 600 });
  assert.equal(computeStats({ sessions: [sess(0), sess(1), sess(2)] }, now).streak, 3);
  assert.equal(computeStats({ sessions: [sess(1), sess(2)] }, now).streak, 2);       // today not played yet
  assert.equal(computeStats({ sessions: [sess(2), sess(3)] }, now).streak, 0);       // streak broken
  assert.equal(computeStats({ sessions: [] }, now).streak, 0);
});

test("week chart and totals", () => {
  const now = at(2026, 11, 28);
  const st = computeStats({ sessions: [{ ts: now, durationSec: 1200 }, { ts: now - DAY, durationSec: 600 }, { ts: now - 30 * DAY, durationSec: 3600 }] }, now);
  assert.equal(st.week.length, 7);
  assert.equal(st.week[6].minutes, 20);
  assert.equal(st.weekMinutes, 30);
  assert.equal(st.totalMinutes, 90);
});

test("recordSession: personal bests, ignores accidental taps, caps history", () => {
  let t = at(2026, 11, 28);
  const s = createStore({ storage: memoryStorage(), now: () => t });
  assert.equal(s.recordSession({ kind: "play", songId: "x", mode: "tempo", durationSec: 1, accuracy: null }).newBest, false);
  assert.equal(s.progress.sessions.length, 0);
  s.recordSession({ kind: "play", songId: "x", mode: "tempo", durationSec: 60, accuracy: 70, stars: 1 });
  const r = s.recordSession({ kind: "play", songId: "x", mode: "tempo", durationSec: 60, accuracy: 90, stars: 3 });
  assert.equal(r.newBest, true);
  s.recordSession({ kind: "play", songId: "x", mode: "tempo", durationSec: 60, accuracy: 50, stars: 1 });
  assert.equal(s.progress.songs.x.accuracy, 90);
  assert.equal(s.progress.songs.x.plays, 3);
  // wait mode / loops do not overwrite the best tempo score
  s.recordSession({ kind: "play", songId: "x", mode: "wait", durationSec: 60, accuracy: 100, stars: 3 });
  assert.equal(s.progress.songs.x.accuracy, 90);
  for (let i = 0; i < 600; i++) s.recordSession({ kind: "scales", durationSec: 30 });
  assert.equal(s.progress.sessions.length, 500);
});

test("favorites, export/import, reset", () => {
  const s = createStore({ storage: memoryStorage() });
  assert.equal(s.toggleFavorite("a"), true);
  assert.equal(s.isFavorite("a"), true);
  assert.equal(s.toggleFavorite("a"), false);
  s.toggleFavorite("b");
  const json = s.exportJson();
  const t = createStore({ storage: memoryStorage() });
  t.importJson(json);
  assert.deepEqual(t.progress.favorites, ["b"]);
  assert.throws(() => t.importJson("{}"));
  assert.throws(() => t.importJson("nope"));
  t.reset();
  assert.deepEqual(t.progress.favorites, []);
});

test("importJson validates and clamps every field", () => {
  const s = createStore({ storage: memoryStorage() });
  s.importJson(JSON.stringify({
    v: 2,
    settings: { a4: 0, tolerance: "nope", gate: "x", latencyMs: 99999, metronome: "yes" },
    progress: { sessions: [{ ts: 1, durationSec: -5, accuracy: 900 }, null, "x", { ts: "bad" }], songs: null, favorites: "oops", seenWelcome: 1 },
  }));
  assert.equal(s.settings.a4, 415);
  assert.equal(s.settings.tolerance, "standard");
  assert.equal(s.settings.gate, DEFAULT_SETTINGS.gate);
  assert.equal(s.settings.latencyMs, 500);
  assert.equal(s.settings.metronome, true);
  assert.deepEqual(s.progress.favorites, []);
  assert.deepEqual(s.progress.songs, {});
  assert.equal(s.progress.seenWelcome, false);
  assert.equal(s.progress.sessions.length, 1);
  assert.equal(s.progress.sessions[0].durationSec, 0);
  assert.equal(s.progress.sessions[0].accuracy, 100);
  s.importJson('{"progress":{"songs":{"a":{"accuracy":"NaN"},"__proto__":{"x":1},"b":5},"favorites":["a",3,"a",null,"b"]}}');
  assert.deepEqual(Object.keys(s.progress.songs), ["a"]);
  assert.deepEqual(s.progress.favorites, ["a", "b"]);
  assert.equal(({}).x, undefined);
  assert.throws(() => s.importJson("x".repeat(3_000_000)), /volumineux/);
  assert.throws(() => s.importJson(JSON.stringify({ v: 99, progress: {} })), /plus récente/);
});

test("running totals survive the 500-session cap", () => {
  const s = createStore({ storage: memoryStorage(), now: () => at(2026, 11, 28) });
  for (let i = 0; i < 520; i++) s.recordSession({ kind: "scales", durationSec: 60 });
  const st = s.stats();
  assert.equal(s.progress.sessions.length, 500);
  assert.equal(st.sessionCount, 520);
  assert.equal(st.totalMinutes, 520);
  const reloaded = createStore({ storage: memoryStorage() });
  reloaded.importJson(s.exportJson());
  assert.equal(reloaded.stats().sessionCount, 520);
});

test("v1 data migrates: totals derived from sessions", () => {
  const storage = memoryStorage();
  storage.setItem("violon.data", JSON.stringify({ v: 1, settings: { a4: 442 }, progress: { sessions: [{ ts: at(2026, 11, 1), kind: "scales", durationSec: 120 }, { ts: at(2026, 11, 2), kind: "scales", durationSec: 180 }], songs: {}, favorites: ["z"] } }));
  const s = createStore({ storage });
  assert.equal(s.settings.a4, 442);
  assert.equal(s.progress.totals.seconds, 300);
  assert.equal(s.progress.totals.sessions, 2);
  assert.deepEqual(s.progress.favorites, ["z"]);
  s.updateSettings({ a4: 443 });
  assert.equal(JSON.parse(storage.getItem("violon.data")).v, 2);
});

test("streak and week iterate by calendar date, also across DST changes", () => {
  // In Europe/Paris: DST ended on 2026-10-25 (25 h day) and started on 2026-03-29 (23 h day).
  const now = at(2026, 10, 27);
  const days = [27, 26, 25, 24, 23].map(d => ({ ts: at(2026, 10, d, 0) + 30 * 60000, durationSec: 600 }));
  const st = computeStats({ sessions: days }, now);
  assert.equal(st.streak, 5);
  assert.deepEqual(st.week.map(d => d.day.slice(5)), ["10-21", "10-22", "10-23", "10-24", "10-25", "10-26", "10-27"]);
  const spring = computeStats({ sessions: [{ ts: at(2026, 3, 29, 0) + 1000, durationSec: 60 }, { ts: at(2026, 3, 28, 23), durationSec: 60 }] }, at(2026, 3, 30, 0) + 1000);
  assert.equal(spring.streak, 2);   // 28th and 29th practised, the 30th not yet
});

test("storage event from another tab refreshes the store", () => {
  const storage = memoryStorage();
  const target = new EventTarget();
  const a = createStore({ storage, target });
  const b = createStore({ storage, target: null });
  let notified = 0;
  a.subscribe(() => notified++);
  b.updateSettings({ a4: 444 });
  assert.equal(a.settings.a4, 440);
  target.dispatchEvent(Object.assign(new Event("storage"), { key: "violon.data" }));
  assert.equal(a.settings.a4, 444);
  assert.equal(notified, 1);
  target.dispatchEvent(Object.assign(new Event("storage"), { key: "other" }));
  assert.equal(notified, 1);
});

test("persist warning is announced once", () => {
  const broken = { getItem: () => null, setItem: () => { throw new Error("quota"); }, removeItem() {} };
  const s = createStore({ storage: broken, target: null });
  assert.equal(s.consumePersistWarning(), false);
  s.updateSettings({ a4: 441 });
  assert.equal(s.consumePersistWarning(), true);
  assert.equal(s.consumePersistWarning(), false);
});

test("stats expose recent sessions, newest first", () => {
  let t = at(2026, 11, 28);
  const s = createStore({ storage: memoryStorage(), now: () => t });
  s.recordSession({ kind: "scales", durationSec: 60, accuracy: 80 });
  t += 1000;
  s.recordSession({ kind: "exercises", durationSec: 90, accuracy: 70 });
  assert.deepEqual(s.stats().recent.map(r => r.kind), ["exercises", "scales"]);
});
