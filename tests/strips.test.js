// Pure parts of the PDF-strips player and of the catalogue merge.
import test from "node:test";
import assert from "node:assert/strict";
import {
  barDurationSec, pxPerSecond, barsPerMinute, validateManifest, buildLayout, barIndexAt, xOfBar, stripIndexAt,
  guessTimeSig, beatsOfSig, TIME_SIGS,
} from "../js/play/stripplayer.js";
import { mergeCatalog, omrSongsFromIndex, DISABLED_SONGS, CATEGORIES } from "../js/play/library.js";

const sys = (width, bars, extra = {}) => ({ img: "strips/x/1.webp", width, height: 140, staffTop: 40, staffHeight: 64, staffStart: 4, bars, page: 1, y: 0, ...extra });

test("scroll speed: one bar lasts beatsPerBar*60/bpm seconds", () => {
  assert.equal(barDurationSec(80, 4), 3);
  assert.equal(barDurationSec(60, 3), 3);
  assert.equal(pxPerSecond(300, 4, 80), 100);          // 300 px in 3 s
  assert.equal(pxPerSecond(300, 4, 160), 200);         // twice the tempo, twice as fast
  assert.equal(barsPerMinute(80, 4), 20);
  assert.equal(beatsOfSig("6/8"), 2);
  assert.equal(beatsOfSig("nonsense"), 4);
  assert.deepEqual(TIME_SIGS.map(t => t.id), ["2/4", "3/4", "4/4", "6/8"]);
});

test("layout: strips abut, edges are bar starts, last edge is the end", () => {
  const L = buildLayout([sys(1000, [300, 500, 700, 1000]), sys(800, [200, 400, 800])]);
  assert.equal(L.strips[1].x, 1000);
  assert.equal(L.totalWidth, 1800);
  assert.equal(L.edges.at(-1), 1800);
  assert.deepEqual(L.edges.slice(1), [300, 500, 700, 1000, 1200, 1400, 1800]);
  assert.equal(L.barCount, L.edges.length - 1);
  assert.equal(L.barWidth, 200);                        // median of 200,200,200,300,200,200,400
  assert.ok(L.edges[0] > 4 && L.edges[0] < 300);        // starts after the clef
});

test("layout: a strip that does not end on a barline still ends the last bar", () => {
  const L = buildLayout([sys(1000, [300, 600])]);
  assert.equal(L.edges.at(-1), 1000);
});

test("bar index <-> x mapping", () => {
  const edges = [10, 100, 250, 400];
  assert.equal(barIndexAt(edges, 0), 0);
  assert.equal(barIndexAt(edges, 10), 0);
  assert.equal(barIndexAt(edges, 99.9), 0);
  assert.equal(barIndexAt(edges, 100), 1);
  assert.equal(barIndexAt(edges, 399), 2);
  assert.equal(barIndexAt(edges, 9999), 2);
  assert.equal(xOfBar(edges, 1), 100);
  assert.equal(xOfBar(edges, 99), 400);
  assert.equal(xOfBar(edges, -3), 10);
  for (let i = 0; i < 3; i++) assert.equal(barIndexAt(edges, xOfBar(edges, i)), i);
  const L = buildLayout([sys(500, [250, 500]), sys(500, [250, 500])]);
  assert.equal(stripIndexAt(L.strips, 10), 0);
  assert.equal(stripIndexAt(L.strips, 600), 1);
});

test("manifest validation", () => {
  const ok = { pieceId: "x", status: "ok", systems: [sys(1000, [500, 1000])] };
  assert.equal(validateManifest(ok).ok, true);
  assert.equal(validateManifest({ ...ok, status: "needs-review" }).ok, true);
  assert.equal(validateManifest({ ...ok, status: "unsupported" }).ok, false);
  assert.equal(validateManifest({ ...ok, systems: [] }).ok, false);
  assert.equal(validateManifest(null).ok, false);
  assert.equal(validateManifest({ ...ok, systems: [{ ...sys(0, []), width: 0 }] }).ok, false);
  assert.equal(validateManifest({ ...ok, systems: [{ ...sys(10, []), bars: undefined }] }).ok, false);
});

test("time signature guessed from the title", () => {
  assert.equal(guessTimeSig("Canon en ré"), "4/4");
  assert.equal(guessTimeSig("Valse bluette"), "3/4");
  assert.equal(guessTimeSig("Beethoven – Minuet in G"), "3/4");
  assert.equal(guessTimeSig("Sicilienne siciliano"), "6/8");
  assert.equal(guessTimeSig("Something in 6/8"), "6/8");
});

const base = [
  { id: "scale-0", generated: { sharps: 0 }, category: "Gammes", title: "Gamme", composer: "x", level: 1 },
  { id: "ode-a-la-joie", title: "Ode", composer: "B", category: "Débutant", level: 1, notation: "C4/1" },
  { id: "canon-pachelbel", title: "Canon en ré", composer: "P", category: "Classique", level: 2, midi: "Midi/x.mid" },
];
const pieces = [
  { id: "ode-to-joy-violon-2", title: "Ode to Joy", category: "Classique", song: "ode-a-la-joie", license: "public" },
  { id: "canon-pachelbel", title: "Canon (Pachelbel)", category: "Classique", song: "canon-pachelbel", license: "cc" },
  { id: "a-thousand-years", title: "A Thousand Years", category: "Pop & films", license: "restricted" },
  { id: "sugar", title: "Sugar Plum", category: "Classique", license: "public" },
  { id: "noel", title: "Petit papa", category: "Noël", license: "public" },
];
const strips = [
  { id: "ode-to-joy-violon-2", status: "ok" }, { id: "canon-pachelbel", status: "ok" }, { id: "a-thousand-years", status: "ok" },
  { id: "sugar", status: "unsupported", warnings: ["partition de piano seul"] }, { id: "noel", status: "needs-review" },
];

test("catalogue merge: every piece is present, the Canon opens the strips, songs keep their judged mode", () => {
  assert.ok(DISABLED_SONGS.has("canon-pachelbel"));
  const cat = mergeCatalog({ base, pieces, strips });
  assert.equal(new Set(cat.map(e => e.id)).size, cat.length, "unique ids");
  for (const p of pieces) assert.ok(cat.some(e => e.id === p.id || e.pieceId === p.id), p.id);
  const canon = cat.find(e => e.id === "canon-pachelbel");
  assert.equal(canon.stripsOnly, true);
  assert.equal(canon.midi, undefined, "judged mapping disabled");
  const ode = cat.find(e => e.id === "ode-a-la-joie");
  assert.equal(ode.hasStrips, true); assert.equal(ode.pieceId, "ode-to-joy-violon-2"); assert.ok(ode.notation);
  assert.ok(!cat.some(e => e.id === "ode-to-joy-violon-2"), "no duplicate for linked pieces");
  assert.equal(cat.find(e => e.id === "sugar").unavailable, "partition de piano seul");
  assert.equal(cat.find(e => e.id === "noel").unavailable, null);
  for (const e of cat.filter(e => e.stripsOnly)) assert.ok(CATEGORIES.includes(e.category), e.category);
});

test("OCR songs index: optional, filtered by confidence, makes notes the default for that piece", () => {
  assert.equal(omrSongsFromIndex(null).size, 0);
  assert.equal(omrSongsFromIndex(undefined).size, 0);
  const idx = [{ pieceId: "a-thousand-years", confidence: "auto", file: "data/songs/a.json" }, { pieceId: "noel", confidence: "low", file: "x" }, { pieceId: "bad" }];
  const omr = omrSongsFromIndex(idx);
  assert.deepEqual([...omr.keys()], ["a-thousand-years"]);
  assert.equal(omrSongsFromIndex({ "a-thousand-years": { confidence: "verified", file: "f.json" } }).size, 1);
  const cat = mergeCatalog({ base, pieces, strips, omr });
  const e = cat.find(x => x.id === "a-thousand-years");
  assert.equal(e.omr, true); assert.equal(e.stripsOnly, undefined); assert.equal(e.hasStrips, true);
});
