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
