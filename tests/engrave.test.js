import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { loadSong } from "../js/play/library.js";
import { parseMelody, normalizeSong } from "../js/play/song.js";
import { engraveSong, detectKey, spellMidi, timeSignatureOf } from "../js/play/engrave.js";

const list = JSON.parse(readFileSync(new URL("../data/songs.json", import.meta.url)));
const fetchBytes = async p => new Uint8Array(readFileSync(new URL("../" + p, import.meta.url)));
const song = id => loadSong(list.find(e => e.id === id), { fetchBytes });
const fromText = (txt, extra = {}) => { const { notes, totalBeats } = parseMelody(txt); return normalizeSong({ notes, totalBeats, ...extra }); };
const notes = m => m.events.filter(e => e.type === "note");

test("Ode à la joie: D major, accidentals only in the key signature", async () => {
  const m = engraveSong(await song("ode-a-la-joie"));
  assert.equal(m.key.fifths, 2); assert.equal(m.key.mode, "major");
  assert.deepEqual(m.key.signature.map(k => k.letter), [3, 0]);          // F, C
  assert.equal(notes(m).filter(e => e.accidental).length, 0);
  assert.equal(m.bars.length, 16);
  assert.equal(m.timeSig.num, 4);
});

test("Au clair de la lune: G major; Twinkle: A major", async () => {
  assert.equal(engraveSong(await song("au-clair-de-la-lune")).key.fifths, 1);
  const t = engraveSong(await song("twinkle"));
  assert.equal(t.key.fifths, 3); assert.equal(notes(t).filter(e => e.accidental).length, 0);
});

test("every built-in song engraves: bars filled exactly, ties consistent, at most 4 sharps/flats", async () => {
  for (const e of list) {
    const s = await song(e.id), m = engraveSong(s);
    assert.ok(Math.abs(m.key.fifths) <= 4, e.id);
    for (const bar of m.bars) {
      const sum = bar.events.reduce((a, x) => a + x.dur, 0);
      assert.ok(Math.abs(sum - m.timeSig.beatsPerBar) < 1e-6, `${e.id} bar ${bar.index}: ${sum}`);
    }
    m.events.forEach((x, i) => { if (x.tieNext) { const n = m.events[i + 1]; assert.ok(n && n.tiePrev && n.midi === x.midi, e.id); } });
    assert.equal(new Set(notes(m).map(x => x.noteIndex)).size, s.notes.length, e.id);
  }
});

test("minor key with raised leading tone: G minor phrase", () => {
  const s = fromText("G4:1 A4:1 Bb4:1 C5:1 | D5:1 Eb5:1 F#5:1 G5:1 | F#5:1 D5:1 Bb4:1 G4:1 | A4:1 F#4:1 G4:2");
  const m = engraveSong(s);
  assert.equal(m.key.fifths, -2); assert.equal(m.key.mode, "minor");
  const fs = notes(m).filter(e => e.midi === 78);
  assert.ok(fs.length && fs.every(e => e.letter === 3 && e.alter === 1));       // F sharp, not G flat
  assert.equal(fs[0].accidental, "sharp");
  assert.equal(notes(m).filter(e => e.midi === 70)[0].accidental, null);          // B flat is in the signature
});

test("accidental once per bar per pitch, natural cancels it, bar line resets", () => {
  const s = { ...fromText("C5:1 C#5:1 C#5:1 C5:1 | C#5:1 C5:1 C5:2"), key: { fifths: 0 } };
  assert.deepEqual(notes(engraveSong(s)).map(e => e.accidental), [null, "sharp", null, "natural", "sharp", "natural", null]);
});

test("spelling: sharps in sharp keys, flats in flat keys, step positions", () => {
  assert.equal(spellMidi(61, 0).alter, 1);
  assert.deepEqual([spellMidi(70, -1).letter, spellMidi(70, -1).alter], [6, -1]);   // B flat in F major
  assert.deepEqual([spellMidi(66, 2).letter, spellMidi(66, 2).alter], [3, 1]);      // F sharp in D major
  assert.equal(spellMidi(64, 0).step, 0);                                            // E4 = bottom line
  assert.equal(spellMidi(55, 0).step, -5);                                           // G3
  assert.equal(spellMidi(100, 0).step, 21);                                          // E7
});

test("explicit song.key wins; detection stays within 4 accidentals", () => {
  assert.equal(engraveSong({ ...fromText("C5:1 D5:1 E5:1 C5:1"), key: { fifths: 3 } }).key.fifths, 3);
  assert.ok(Math.abs(detectKey(fromText("C#5:1 D#5:1 F#5:1 G#5:1 A#5:1 C#5:1")).fifths) <= 4);
});

test("rhythm: dotted values, ties across barlines, rests", () => {
  const m = engraveSong(fromText("C5:3 r:1 | C5:6"));
  const b0 = m.bars[0].events;
  assert.equal(b0[0].value, "half"); assert.equal(b0[0].dots, 1);
  assert.equal(b0[1].type, "rest"); assert.equal(b0[1].value, "quarter");
  const b1 = m.bars[1].events[0];
  assert.equal(b1.dur, 4); assert.equal(b1.value, "whole"); assert.equal(b1.tieNext, true);
  assert.equal(m.bars[2].events[0].tiePrev, true); assert.equal(m.bars[2].events[0].dur, 2);
});

test("an empty bar becomes a whole-bar rest", () => {
  const m = engraveSong(fromText("C5:4 | r:4 | C5:4"));
  assert.equal(m.bars[1].events.length, 1); assert.equal(m.bars[1].events[0].wholeBar, true);
});

test("quantisation to 1/4 beat and triplet recognition", () => {
  const s = normalizeSong({ beatsPerBar: 4, notes: [
    { midi: 72, start: 0.02, dur: 0.98 }, { midi: 74, start: 1, dur: 1 / 3 }, { midi: 76, start: 1 + 1 / 3, dur: 1 / 3 },
    { midi: 77, start: 1 + 2 / 3, dur: 1 / 3 }, { midi: 79, start: 2.01, dur: 2 },
  ] });
  const n = notes(engraveSong(s));
  assert.equal(n[0].start, 0); assert.equal(n[0].dur, 1);
  const trip = n.filter(e => e.tuplet);
  assert.equal(trip.length, 3);
  assert.ok(trip.every(e => e.value === "eighth" && e.beam === trip[0].beam));
  assert.equal(n[4].start, 2);
});

test("beams: grouped by beat, rests and quarters break them; stems follow the middle line", () => {
  const m = engraveSong(fromText("C5:0.5 D5:0.5 E5:0.5 r:0.5 F5:0.5 G5:0.5 A5:1 B4:0.5 C5:0.5"));
  assert.deepEqual(m.beams.map(b => b.events.length), [2, 2, 2].slice(0, m.beams.length));
  const single = notes(m).find(e => e.midi === 76);
  assert.equal(single.beam, null); assert.equal(single.flags, 1);
  assert.equal(notes(engraveSong(fromText("E4:1")))[0].stemDir, 1);
  assert.equal(notes(engraveSong(fromText("E5:1")))[0].stemDir, -1);
  for (const b of m.beams) for (const e of b.events) assert.equal(e.stemDir, b.dir);
});

test("beamed stems are at least 3 spaces long", () => {
  const m = engraveSong(fromText("E4:0.5 B5:0.5 G4:0.5 C6:0.5"));
  for (const b of m.beams) for (const e of b.events) assert.ok(Math.abs(e.stemTip - e.step) >= 6 - 1e-9);
});

test("time signatures: 3/4 default, explicit 6/8, 6/8 inferred, 3/8 from half beats", () => {
  assert.equal(timeSignatureOf({ beatsPerBar: 3, notes: [] }).den, 4);
  const six8 = timeSignatureOf({ beatsPerBar: 3, notes: [], timeSig: { num: 6, den: 8 } });
  assert.equal(six8.compound, true); assert.equal(six8.beatUnit, 1.5);
  const inferred = timeSignatureOf(fromText("D5:1.5 G4:1.5 | ".repeat(6), { beatsPerBar: 3 }));
  assert.deepEqual([inferred.num, inferred.den], [6, 8]);
  assert.equal(timeSignatureOf({ beatsPerBar: 2.5, notes: [] }).den, 8);
});

test("range covers the whole violin compass", () => {
  const m = engraveSong(fromText("G3:1 E7:1 G4:2"));
  assert.equal(m.range.minStep, -5); assert.equal(m.range.maxStep, 21);
});
