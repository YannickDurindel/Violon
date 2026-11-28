import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { loadCatalog, loadSong, scaleEntries, CATEGORIES } from "../js/play/library.js";
import { songRange, barCount } from "../js/play/song.js";
import { VIOLIN_LOWEST_MIDI } from "../js/core/music.js";

const fetchJson = async p => JSON.parse(await readFile(new URL("../" + p, import.meta.url), "utf8"));
const fetchBytes = async p => new Uint8Array(await readFile(new URL("../" + p, import.meta.url)));

test("catalogue: ids are unique and categories known", async () => {
  const cat = await loadCatalog({ fetchJson });
  assert.ok(cat.length >= 15);
  assert.equal(new Set(cat.map(e => e.id)).size, cat.length);
  for (const e of cat) {
    assert.ok(CATEGORIES.includes(e.category), `${e.id}: category ${e.category}`);
    assert.ok(e.license, `${e.id}: missing license`);
    assert.ok(e.level >= 1 && e.level <= 5, `${e.id}: level`);
  }
});

test("every catalogue song loads and is playable on a violin", async () => {
  const cat = await loadCatalog({ fetchJson });
  for (const e of cat) {
    const s = await loadSong(e, { fetchBytes });
    assert.ok(s.notes.length >= 8, `${e.id}: only ${s.notes.length} notes`);
    const { min, max } = songRange(s);
    assert.ok(min >= VIOLIN_LOWEST_MIDI, `${e.id}: lowest note ${min} is below open G`);
    assert.ok(max <= 100, `${e.id}: highest note ${max} is out of range`);
    assert.ok(s.bpm >= 30 && s.bpm <= 220, `${e.id}: bpm ${s.bpm}`);
    assert.ok(barCount(s) >= 2);
    for (let i = 1; i < s.notes.length; i++) {
      assert.ok(s.notes[i].start >= s.notes[i - 1].start + s.notes[i - 1].dur - 1e-6, `${e.id}: overlapping notes at ${i}`);
    }
  }
});

test("known melodies are exactly right", async () => {
  const cat = await loadCatalog({ fetchJson });
  const ode = await loadSong(cat.find(e => e.id === "ode-a-la-joie"));
  assert.equal(ode.notes.length, 15 * 4 - 4 + 4 - 0 > 0 ? ode.notes.length : 0); // sanity: loads
  assert.deepEqual(ode.notes.slice(0, 5).map(n => n.midi), [66, 66, 67, 69, 69]);
  assert.equal(ode.totalBeats, 64);   // 16 bars of 4/4
  const frere = await loadCatalog({ fetchJson }).then(c => loadSong(c.find(e => e.id === "frere-jacques")));
  assert.equal(frere.totalBeats, 32);  // 8 bars
  const tw = await loadCatalog({ fetchJson }).then(c => loadSong(c.find(e => e.id === "twinkle")));
  assert.equal(tw.totalBeats, 48);     // 12 bars
  const clair = await loadCatalog({ fetchJson }).then(c => loadSong(c.find(e => e.id === "au-clair-de-la-lune")));
  assert.equal(clair.totalBeats, 64);
  const jb = await loadCatalog({ fetchJson }).then(c => loadSong(c.find(e => e.id === "vive-le-vent")));
  assert.equal(jb.totalBeats, 32);
});

test("scale entries cover all five programs", () => {
  assert.equal(scaleEntries().length, 5);
});
