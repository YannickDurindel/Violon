import test from "node:test";
import assert from "node:assert/strict";
import { noteNameToMidi, parseMelody, normalizeSong, songFromScale, suggestOctaveShift, barCount, songRange, foldIntoRange } from "../js/play/song.js";
import { parseMidi, midiToSong, skyline, pickMelodyTrack, describeTracks } from "../js/play/midi.js";

test("note names", () => {
  assert.equal(noteNameToMidi("C4"), 60);
  assert.equal(noteNameToMidi("A4"), 69);
  assert.equal(noteNameToMidi("F#4"), 66);
  assert.equal(noteNameToMidi("Bb3"), 58);
  assert.equal(noteNameToMidi("G3"), 55);
  assert.equal(noteNameToMidi("H4"), null);
});

test("parseMelody handles rests, bar lines and fractions", () => {
  const { notes, totalBeats } = parseMelody("G4:1 A4:1/2 r:1/2 | B4:2");
  assert.deepEqual(notes.map(n => [n.midi, n.start, n.dur]), [[67, 0, 1], [69, 1, 0.5], [71, 2, 2]]);
  assert.equal(totalBeats, 4);
  assert.throws(() => parseMelody("G4:x"));
  assert.throws(() => parseMelody("Z9:1"));
});

test("normalizeSong sorts, de-overlaps and rejects empties", () => {
  const s = normalizeSong({ bpm: 100, notes: [{ midi: 62, start: 1, dur: 5 }, { midi: 60, start: 0, dur: 3 }] });
  assert.equal(s.notes[0].dur, 1); // cut where the next note starts
  assert.equal(s.totalBeats, 6);
  assert.throws(() => normalizeSong({ notes: [] }));
  assert.throws(() => normalizeSong(null));
});

test("scale songs and helpers", () => {
  const s = songFromScale(1, { roundTrip: false });
  assert.equal(s.notes.length, 17);
  assert.equal(barCount(s), 5);
  assert.deepEqual(songRange(s), { min: 55, max: 83 });
  assert.equal(suggestOctaveShift(normalizeSong({ notes: [{ midi: 43, start: 0, dur: 1 }, { midi: 50, start: 1, dur: 1 }] })), 12);
});

// ---- build a tiny SMF in memory ----
function vlq(n) { const out = [n & 0x7f]; while ((n >>= 7) > 0) out.unshift((n & 0x7f) | 0x80); return out; }
function smf(tracks, ppq = 480, format = 1) {
  const head = [0x4d, 0x54, 0x68, 0x64, 0, 0, 0, 6, 0, format, 0, tracks.length, ppq >> 8, ppq & 255];
  const body = tracks.flatMap(ev => {
    const bytes = ev.flat();
    return [0x4d, 0x54, 0x72, 0x6b, (bytes.length >> 24) & 255, (bytes.length >> 16) & 255, (bytes.length >> 8) & 255, bytes.length & 255, ...bytes];
  });
  return Uint8Array.from([...head, ...body]);
}
const on = (dt, n, v = 80) => [...vlq(dt), 0x90, n, v];
const off = (dt, n) => [...vlq(dt), 0x80, n, 0];

test("MIDI: parses notes, tempo, time signature, running status", () => {
  const meta = [
    [0, 0xff, 0x51, 3, 0x07, 0xa1, 0x20],        // 500000 µs = 120 bpm
    [0, 0xff, 0x58, 4, 3, 2, 24, 8],             // 3/4
    [0, 0xff, 0x2f, 0],
  ];
  const melody = [
    [0, 0xff, 0x03, 6, ...Buffer.from("Violin")],
    on(0, 69), off(480, 69), on(0, 71), off(480, 71),
    [0, 0xff, 0x2f, 0],
  ];
  const parsed = parseMidi(smf([meta, melody]));
  assert.equal(parsed.ppq, 480);
  assert.equal(parsed.tracks[1].name, "Violin");
  assert.equal(parsed.tracks[1].notes.length, 2);
  const song = midiToSong(parsed, { title: "t" });
  assert.equal(song.bpm, 120);
  assert.equal(song.beatsPerBar, 3);
  assert.deepEqual(song.notes.map(n => [n.midi, n.start, n.dur]), [[69, 0, 1], [71, 1, 1]]);
});

test("MIDI: note-on velocity 0 is a note-off, running status works", () => {
  const trk = [[0, 0x90, 60, 90], [...vlq(240), 60, 0], [0, 62, 90], [...vlq(240), 62, 0], [0, 0xff, 0x2f, 0]];
  const parsed = parseMidi(smf([trk]));
  assert.equal(parsed.tracks[0].notes.length, 2);
  assert.equal(parsed.tracks[0].notes[0].durTick, 240);
});

test("MIDI: rejects garbage", () => {
  assert.throws(() => parseMidi(Uint8Array.from([1, 2, 3, 4, 5, 6, 7, 8])), /MIDI/);
});

test("skyline keeps the top note of chords and trims overlaps", () => {
  const notes = [
    { midi: 60, startTick: 0, durTick: 960, vel: 80 },
    { midi: 72, startTick: 0, durTick: 480, vel: 80 },
    { midi: 74, startTick: 240, durTick: 480, vel: 80 },
  ];
  const line = skyline(notes, 480);
  assert.deepEqual(line.map(n => [n.midi, n.durTick]), [[72, 240], [74, 480]]);
});

test("track picker prefers a named violin track, else the melodic one", () => {
  const chords = [on(0, 48), on(0, 52), on(0, 55), off(480, 48), off(0, 52), off(0, 55), [0, 0xff, 0x2f, 0]];
  const mel = [...Array(8).keys()].flatMap(i => [on(i === 0 ? 0 : 0, 69 + i), off(240, 69 + i)]);
  mel.push([0, 0xff, 0x2f, 0]);
  const parsed = parseMidi(smf([chords, mel]));
  assert.equal(pickMelodyTrack(parsed), 1);
  assert.equal(describeTracks(parsed).length, 2);
});

test("foldIntoRange moves stray low/high notes by octaves and leaves the rest alone", () => {
  const s = normalizeSong({ notes: [{ midi: 54, start: 0, dur: 1 }, { midi: 60, start: 1, dur: 1 }, { midi: 105, start: 2, dur: 1 }] });
  const { song, folded } = foldIntoRange(s);
  assert.equal(folded, 2);
  assert.deepEqual(song.notes.map(n => n.midi), [66, 60, 93]);
  assert.equal(foldIntoRange(song).folded, 0);
});

test("parseMelody rejects missing, zero and non-finite durations", () => {
  for (const bad of ["G4", "G4:0", "G4:-1", "G4:1/0", "r:x"]) assert.throws(() => parseMelody(bad), /invalide|Durée/, bad);
  assert.equal(parseMelody("r:2 G4:1.5").totalBeats, 3.5);
});

test("normalizeSong keeps warnings and drops non-finite notes", () => {
  const s = normalizeSong({ notes: [{ midi: 60, start: 0, dur: 1 }, { midi: NaN, start: 1, dur: 1 }, { midi: 62, start: 1, dur: 0 }], warnings: ["w"] });
  assert.equal(s.notes.length, 1);
  assert.deepEqual(s.warnings, ["w"]);
  assert.deepEqual(normalizeSong({ notes: [{ midi: 60, start: 0, dur: 1 }] }).warnings, []);
});
