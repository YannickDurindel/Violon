import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import {
  loadCatalog, loadSong, scaleEntries, CATEGORIES, importId, stableHash, songFromMidiFile,
  saveImportedSong, loadImportedSong, listImportedSongs, deleteImportedSong, IMPORTS_KEY, IMPORTS_MAX_SONGS,
} from "../js/play/library.js";
import { songRange, barCount, parseMelody, normalizeSong } from "../js/play/song.js";
import { VIOLIN_LOWEST_MIDI } from "../js/core/music.js";

const fetchJson = async p => JSON.parse(await readFile(new URL("../" + p, import.meta.url), "utf8"));
const fetchBytes = async p => new Uint8Array(await readFile(new URL("../" + p, import.meta.url)));

const NAMES = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"];
const nm = m => NAMES[m % 12] + (Math.floor(m / 12) - 1);
const load = async id => loadSong((await loadCatalog({ fetchJson })).find(e => e.id === id), { fetchBytes });

test("catalogue: ids are unique and categories known", async () => {
  const cat = await loadCatalog({ fetchJson });
  assert.ok(cat.length >= 20, `only ${cat.length} entries`);
  assert.equal(new Set(cat.map(e => e.id)).size, cat.length);
  for (const e of cat) {
    assert.ok(CATEGORIES.includes(e.category), `${e.id}: category ${e.category}`);
    assert.ok(e.license, `${e.id}: missing license`);
    assert.ok(e.source, `${e.id}: missing source`);
    assert.ok(e.title && e.composer, `${e.id}: title/composer`);
    assert.ok(e.level >= 1 && e.level <= 5, `${e.id}: level`);
  }
  for (const level of [1, 2, 3, 4]) assert.ok(cat.some(e => e.level === level), `no song at level ${level}`);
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

test("notation songs: every bar adds up to the time signature", async () => {
  const list = await fetchJson("data/songs.json");
  for (const e of list.filter(x => x.notation)) {
    const bars = e.notation.split("|").map(b => b.trim()).filter(Boolean);
    bars.forEach((bar, i) => {
      const { totalBeats } = parseMelody(bar);
      assert.ok(Math.abs(totalBeats - e.beatsPerBar) < 1e-9, `${e.id}: bar ${i + 1} has ${totalBeats} beats, expected ${e.beatsPerBar}`);
    });
    const song = await loadSong(e);
    assert.equal(song.totalBeats, bars.length * e.beatsPerBar, `${e.id}: total beats`);
    assert.equal(barCount(song), bars.length);
  }
});

test("notation songs end on their tonic and sit in first position", async () => {
  const tonic = {
    "ode-a-la-joie": "D", "au-clair-de-la-lune": "G", "frere-jacques": "G", twinkle: "A", "twinkle-croches": "A",
    "mary-lamb": "G", "hot-cross-buns": "G", "row-row-row": "D", "joyeux-anniversaire": "G", "cordes-a-vide": "G",
  };
  for (const [id, pc] of Object.entries(tonic)) {
    const s = await load(id);
    assert.equal(nm(s.notes.at(-1).midi).replace(/\d/, ""), pc, `${id} should end on ${pc}`);
    assert.equal(s.folded ?? 0, 0, `${id}: written below the violin range`);
    assert.ok(songRange(s).max <= 81, `${id}: goes above A5`);
  }
});

test("known melodies are exactly right", async () => {
  const seq = async id => (await load(id)).notes.map(n => nm(n.midi)).join(" ");
  assert.equal(await seq("ode-a-la-joie"),
    "F#4 F#4 G4 A4 A4 G4 F#4 E4 D4 D4 E4 F#4 F#4 E4 E4 F#4 F#4 G4 A4 A4 G4 F#4 E4 D4 D4 E4 F#4 E4 D4 D4 " +
    "E4 E4 F#4 D4 E4 F#4 G4 F#4 D4 E4 F#4 G4 F#4 E4 D4 E4 A3 F#4 F#4 G4 A4 A4 G4 F#4 E4 D4 D4 E4 F#4 E4 D4 D4");
  assert.equal(await seq("au-clair-de-la-lune"),
    "G4 G4 G4 A4 B4 A4 G4 B4 A4 A4 G4 G4 G4 G4 A4 B4 A4 G4 B4 A4 A4 G4 A4 A4 A4 A4 E4 E4 A4 G4 F#4 E4 D4 G4 G4 G4 A4 B4 A4 G4 B4 A4 A4 G4");
  assert.equal(await seq("frere-jacques"),
    "G4 A4 B4 G4 G4 A4 B4 G4 B4 C5 D5 B4 C5 D5 D5 E5 D5 C5 B4 G4 D5 E5 D5 C5 B4 G4 G4 D4 G4 G4 D4 G4");
  assert.equal(await seq("twinkle"),
    "A4 A4 E5 E5 F#5 F#5 E5 D5 D5 C#5 C#5 B4 B4 A4 E5 E5 D5 D5 C#5 C#5 B4 E5 E5 D5 D5 C#5 C#5 B4 A4 A4 E5 E5 F#5 F#5 E5 D5 D5 C#5 C#5 B4 B4 A4");
  assert.equal(await seq("mary-lamb"), "B4 A4 G4 A4 B4 B4 B4 A4 A4 A4 B4 D5 D5 B4 A4 G4 A4 B4 B4 B4 B4 A4 A4 B4 A4 G4");
  assert.equal(await seq("hot-cross-buns"), "B4 A4 G4 B4 A4 G4 G4 G4 G4 G4 A4 A4 A4 A4 B4 A4 G4");
  assert.equal(await seq("joyeux-anniversaire"), "D4 D4 E4 D4 G4 F#4 D4 D4 E4 D4 A4 G4 D4 D4 D5 B4 G4 F#4 E4 C5 C5 B4 G4 A4 G4");
  assert.equal(await seq("row-row-row"), "D4 D4 D4 E4 F#4 F#4 E4 F#4 G4 A4 D5 D5 D5 A4 A4 A4 F#4 F#4 F#4 D4 D4 D4 A4 G4 F#4 E4 D4");
  assert.equal((await load("ode-a-la-joie")).totalBeats, 64);
  assert.equal((await load("frere-jacques")).totalBeats, 32);
  assert.equal((await load("twinkle")).totalBeats, 48);
  assert.equal((await load("au-clair-de-la-lune")).totalBeats, 64);
  assert.equal((await load("vive-le-vent")).totalBeats, 32);
});

test("rhythm: dotted figures and 6/8, 3/4 bars", async () => {
  const ode = await load("ode-a-la-joie");
  assert.deepEqual(ode.notes.slice(12, 15).map(n => [n.start, n.dur]), [[12, 1.5], [13.5, 0.5], [14, 2]]);
  const row = await load("row-row-row");
  assert.equal(row.beatsPerBar, 3);
  assert.equal(barCount(row), 8);
  const hb = await load("joyeux-anniversaire");
  assert.equal(hb.beatsPerBar, 3);
  assert.equal(barCount(hb), 9);
});

test("the twinkle rhythm variation is the same tune as the original", async () => {
  const a = await load("twinkle"), b = await load("twinkle-croches");
  assert.equal(b.totalBeats, a.totalBeats);
  for (const n of a.notes) {
    const hit = b.notes.find(x => Math.abs(x.start - n.start) < 1e-9);
    assert.equal(hit?.midi, n.midi);
  }
});

test("Canon (Pachelbel) matches the user's PDF (Canon.pachelbel.pdf, read bar by bar)", async () => {
  const canon = await load("canon-pachelbel");
  const names = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"];
  const bar = n => canon.notes.filter(x => x.start >= (n - 1) * 4 && x.start < n * 4).map(x => names[x.midi % 12] + (Math.floor(x.midi / 12) - 1));
  assert.equal(canon.beatsPerBar, 4);
  assert.equal(canon.totalBeats, 116);                       // 29 bars: the two rest bars of the PDF are dropped
  assert.deepEqual(bar(1), ["F#5", "E5", "D5", "C#5"]);       // PDF bar 3: the theme
  assert.deepEqual(bar(2), ["B4", "A4", "B4", "C#5"]);
  assert.deepEqual(bar(3), ["D5", "C#5", "B4", "A4"]);
  assert.deepEqual(bar(4), ["G4", "F#4", "G4", "E4"]);
  // PDF bar 11 (16th notes) and bar 14 were misread by the OCR and corrected by hand
  assert.deepEqual(bar(9), "D5 C#5 D5 D4 C#4 A4 E4 F#4 D4 D5 C#5 B4 C#5 F#5 A5 B5".split(" "));
  assert.deepEqual(bar(12), "D4 B3 B4 C#5 D5 C#5 B4 A4 G4 F#4 E4 B4 A4 B4 A4 G4".split(" "));
  assert.deepEqual(bar(29), ["D4"]);                          // final bar: whole note with fermata
  assert.equal(canon.notes[canon.notes.length - 1].dur, 4);
  assert.ok(songRange(canon).min >= VIOLIN_LOWEST_MIDI);
  // every bar is filled exactly, except the two bars that contain an eighth rest in the PDF (bars 15 and 17)
  for (let b = 1; b <= 29; b++) {
    const sum = canon.notes.filter(x => x.start >= (b - 1) * 4 && x.start < b * 4).reduce((a, x) => a + x.dur, 0);
    if (b === 13 || b === 15) assert.ok(Math.abs(sum - 3.5) < 1e-9, `bar ${b}: ${sum}`);
    else assert.ok(Math.abs(sum - 4) < 1e-9, `bar ${b}: ${sum}`);
  }
});

test("Mutopia MIDI songs resolve to a sensible melody track", async () => {
  for (const id of ["soldiers-joy", "red-apple-rag", "martini-gavotte", "ave-maria-gounod"]) {
    const s = await load(id);
    assert.ok(s.notes.length >= 100, `${id}: ${s.notes.length} notes`);
    assert.equal(s.beatsPerBar, 4, id);
    assert.ok(!s.truncated, id);
    assert.ok(s.totalBeats > 60, id);
  }
});

test("scale entries cover all five programs", () => {
  assert.equal(scaleEntries().length, 5);
});

// ---- imported songs: ids and persistence ----
function fakeStorage(limit = Infinity) {
  const m = new Map();
  return {
    getItem: k => m.has(k) ? m.get(k) : null,
    setItem: (k, v) => { if (v.length > limit) throw new Error("QuotaExceededError"); m.set(k, v); },
    removeItem: k => m.delete(k),
  };
}
const demoSong = (id, n = 20) => normalizeSong({
  id, title: "Étude n°1", bpm: 90, beatsPerBar: 3,
  notes: Array.from({ length: n }, (_, i) => ({ midi: 60 + (i % 12), start: i * 0.5, dur: 0.5 })),
});

test("import ids: accented / non-ASCII titles never collide", () => {
  const ids = ["Étude", "Etude", "Ëtude", "étude", "日本の歌", "歌の日本", "🎻", "🎼", "---", "___"].map(t => importId(t, 100));
  assert.equal(new Set(ids).size, ids.length);
  assert.ok(ids.every(i => /^import-[a-z0-9-]+$/.test(i)), ids.join(","));
  assert.equal(importId("Étude", 5), importId("Étude", 5));
  assert.notEqual(importId("Étude", 5), importId("Étude", 6));
  assert.equal(stableHash("abc"), stableHash("abc"));
});

test("imported songs: save / load / list / delete round-trip", () => {
  const storage = fakeStorage();
  assert.deepEqual(listImportedSongs({ storage }), []);
  assert.equal(loadImportedSong("nope", { storage }), null);
  const song = { ...demoSong("import-a"), folded: 2, warnings: ["x"] };
  assert.deepEqual(saveImportedSong(song, { storage }), { ok: true, id: "import-a" });
  const back = loadImportedSong("import-a", { storage });
  assert.equal(back.title, "Étude n°1");
  assert.equal(back.notes.length, 20);
  assert.equal(back.beatsPerBar, 3);
  assert.equal(back.folded, 2);
  assert.deepEqual(back.warnings, ["x"]);
  assert.deepEqual(back.notes[3], song.notes[3]);
  saveImportedSong(demoSong("import-a", 30), { storage });
  saveImportedSong(demoSong("import-b"), { storage });
  assert.equal(listImportedSongs({ storage }).length, 2);
  assert.equal(listImportedSongs({ storage })[0].imported, true);
  assert.equal(deleteImportedSong("import-a", { storage }), true);
  assert.equal(deleteImportedSong("import-a", { storage }), false);
  assert.deepEqual(listImportedSongs({ storage }).map(s => s.id), ["import-b"]);
});

test("imported songs: defensive against corrupt, foreign and missing storage", () => {
  const storage = fakeStorage();
  for (const bad of ["{not json", "null", "[]", JSON.stringify({ v: 99, songs: [] }), JSON.stringify({ v: 1, songs: "x" }),
    JSON.stringify({ v: 1, songs: [{ id: 1 }, null, { id: "a", title: "t", notes: [["x"]] }] })]) {
    storage.setItem(IMPORTS_KEY, bad);
    assert.deepEqual(listImportedSongs({ storage }), [], bad);
    assert.equal(loadImportedSong("a", { storage }), null);
  }
  assert.equal(saveImportedSong(demoSong("ok"), { storage }).ok, true);
  assert.equal(saveImportedSong(null, { storage }).ok, false);
  assert.equal(saveImportedSong(demoSong("x"), { storage: null }).ok, false);
  assert.equal(saveImportedSong({ id: "e", notes: [] }, { storage }).ok, false);
  const throwing = { getItem() { throw new Error("denied"); }, setItem() { throw new Error("denied"); } };
  assert.deepEqual(listImportedSongs({ storage: throwing }), []);
  assert.equal(saveImportedSong(demoSong("x"), { storage: throwing }).ok, false);
});

test("imported songs: count and size are capped, oldest evicted first", () => {
  const storage = fakeStorage();
  for (let i = 0; i < IMPORTS_MAX_SONGS + 5; i++) saveImportedSong(demoSong("import-" + i, 8), { storage });
  const ids = listImportedSongs({ storage }).map(s => s.id);
  assert.equal(ids.length, IMPORTS_MAX_SONGS);
  assert.ok(!ids.includes("import-0") && ids.includes("import-" + (IMPORTS_MAX_SONGS + 4)));
  const small = fakeStorage(4000);
  for (let i = 0; i < 6; i++) assert.equal(saveImportedSong(demoSong("q" + i, 40), { storage: small }).ok, true);
  assert.ok(listImportedSongs({ storage: small }).length < 6);
  assert.ok(loadImportedSong("q5", { storage: small }));
  assert.equal(saveImportedSong(demoSong("huge", 120000), { storage }).ok, false);
});

test("songFromMidiFile: stable id, warnings, folded count", async () => {
  const bytes = await fetchBytes("Midi/pachelbel-canon.mid");
  const s = songFromMidiFile(bytes, "Étude_n°1.mid");
  assert.equal(s.title, "Étude n°1");
  assert.match(s.id, /^import-etude-n-1-[a-z0-9]+$/);
  assert.equal(s.category, "Mes fichiers");
  assert.equal(s.folded, 3);
  assert.ok(Array.isArray(s.warnings));
  assert.throws(() => songFromMidiFile(new Uint8Array(40), "x.mid"), /MIDI/);
});

function smfBytes(note) {
  const ev = [];
  for (let i = 0; i < 8; i++) ev.push(0, 0x90, note + i, 80, 0x83, 0x60, 0x80, note + i, 0);
  ev.push(0, 0xff, 0x2f, 0);
  return [0x4d, 0x54, 0x68, 0x64, 0, 0, 0, 6, 0, 0, 0, 1, 0x01, 0xe0, 0x4d, 0x54, 0x72, 0x6b, 0, 0, 0, ev.length, ...ev];
}

test("two different files with the same name and size get different ids", () => {
  const a = Uint8Array.from(smfBytes(60)), b = Uint8Array.from(smfBytes(62));
  assert.equal(a.length, b.length);
  assert.notEqual(songFromMidiFile(a, "Etude.mid").id, songFromMidiFile(b, "Etude.mid").id);
  assert.equal(songFromMidiFile(a, "Etude.mid").id, songFromMidiFile(Uint8Array.from(a), "Etude.mid").id);
});

test("deleting an import never wipes the others when storage fails", () => {
  const m = new Map();
  let failing = false;
  const storage = { getItem: k => m.get(k) ?? null, setItem: (k, v) => { if (failing) throw new Error("x"); m.set(k, v); }, removeItem: k => m.delete(k) };
  saveImportedSong(demoSong("a"), { storage }); saveImportedSong(demoSong("b"), { storage });
  failing = true;
  assert.equal(deleteImportedSong("a", { storage }), false);
  failing = false;
  assert.equal(listImportedSongs({ storage }).length, 2);
});

test("compound flag and truncation survive a save / load", () => {
  const storage = fakeStorage();
  saveImportedSong({ ...demoSong("c"), compound: "6/8", truncated: true }, { storage });
  const back = loadImportedSong("c", { storage });
  assert.equal(back.compound, "6/8");
  assert.equal(back.truncated, true);
});
