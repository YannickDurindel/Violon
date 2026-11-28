import test from "node:test";
import assert from "node:assert/strict";
import { parseMidi, midiToSong, pickMelodyTrack, describeTracks, meterInfo, makeTickClock, MAX_NOTES, PLAYABLE_NOTES } from "../js/play/midi.js";

// ---- tiny SMF builder ----
function vlq(n) { const out = [n & 0x7f]; while ((n >>= 7) > 0) out.unshift((n & 0x7f) | 0x80); return out; }
function smf(tracks, ppq = 480, format = 1) {
  const head = [0x4d, 0x54, 0x68, 0x64, 0, 0, 0, 6, 0, format, 0, tracks.length, ppq >> 8, ppq & 255];
  const body = tracks.flatMap(ev => {
    const bytes = ev.flat();
    return [0x4d, 0x54, 0x72, 0x6b, (bytes.length >>> 24) & 255, (bytes.length >>> 16) & 255, (bytes.length >>> 8) & 255, bytes.length & 255, ...bytes];
  });
  return Uint8Array.from([...head, ...body]);
}
const on = (dt, n, v = 80, ch = 0) => [...vlq(dt), 0x90 | ch, n, v];
const off = (dt, n, ch = 0) => [...vlq(dt), 0x80 | ch, n, 0];
const end = [0, 0xff, 0x2f, 0];
const tempo = (dt, us) => [...vlq(dt), 0xff, 0x51, 3, (us >> 16) & 255, (us >> 8) & 255, us & 255];
const tsig = (dt, num, den) => [...vlq(dt), 0xff, 0x58, 4, num, Math.log2(den), 24, 8];
/** n quarter notes (ppq 480) starting at tick 0 */
const run = (n, ch = 0, base = 60) => Array.from({ length: n }, (_, i) => [on(i ? 0 : 0, base + (i % 12), 80, ch), off(480, base + (i % 12), ch)]).flat();

test("format 0: channels are split, percussion is dropped, the melody is found", () => {
  const events = [];
  // melody on channel 0 (violin range), chords on channel 1 (low), drums on channel 9 (busy)
  for (let i = 0; i < 16; i++) {
    events.push(on(i ? 0 : 0, 69 + (i % 5), 90, 0), on(0, 48, 60, 1), on(0, 52, 60, 1), on(0, 36, 100, 9));
    events.push(off(480, 69 + (i % 5), 0), off(0, 48, 1), off(0, 52, 1), off(0, 36, 9));
  }
  events.push(end);
  const parsed = parseMidi(smf([events], 480, 0));
  assert.equal(parsed.format, 0);
  assert.equal(parsed.tracks.length, 2, "channels 0 and 1 only");
  assert.ok(parsed.tracks.every(t => t.notes.every(n => n.channel !== 9)));
  assert.match(parsed.tracks[0].name, /canal 1/);
  const idx = pickMelodyTrack(parsed);
  const song = midiToSong(parsed, { title: "t" });
  assert.equal(parsed.tracks[idx].notes[0].channel, 0);
  assert.equal(song.notes.length, 16);
  assert.ok(song.notes.every(n => n.midi >= 69 && n.midi <= 73), "melody, not bass or drums");
  assert.ok(describeTracks(parsed).every(t => t.min !== 36));
});

test("a file with only percussion gives a friendly error", () => {
  const events = [...run(8, 9, 36), end];
  const parsed = parseMidi(smf([events]));
  assert.throws(() => pickMelodyTrack(parsed), /aucune note jouable/);
  assert.throws(() => midiToSong(parsed), /aucune note jouable/);
});

test("tempo map: rhythm stays right and the average tempo is reported", () => {
  // 4 quarters at 120 bpm (0.5 s each), then 4 quarters at 240 bpm (0.25 s each)
  const meta = [tempo(0, 500000), tempo(4 * 480, 250000), end];
  const mel = [...run(8), end];
  const parsed = parseMidi(smf([meta, mel]));
  assert.equal(parsed.tempos.length, 2);
  const song = midiToSong(parsed, {});
  // 8 beats in 2 s + 1 s = 3 s  ->  160 bpm average
  assert.ok(Math.abs(song.bpm - 160) < 1e-6, `bpm ${song.bpm}`);
  assert.ok(song.warnings.some(w => /tempo varie/.test(w)));
  // the fifth note sounds 2 s into the piece = 5.333 beats at 160 bpm
  assert.ok(Math.abs(song.notes[4].start - (2 * 160) / 60) < 1e-6);
  // real duration is preserved: the last note ends at 3 s
  const lastEnd = song.notes[7].start + song.notes[7].dur;
  assert.ok(Math.abs((lastEnd * 60) / song.bpm - 3) < 1e-6);
});

test("tempo clock converts ticks to seconds across changes", () => {
  const clock = makeTickClock([{ tick: 0, usPerBeat: 500000 }, { tick: 960, usPerBeat: 1000000 }], 480);
  assert.equal(clock(0), 0);
  assert.equal(clock(960), 1);
  assert.equal(clock(960 + 480), 2);
});

test("a single constant tempo keeps exact beats and no warning", () => {
  const parsed = parseMidi(smf([[tempo(0, 600000), end], [...run(4), end]]));
  const song = midiToSong(parsed, {});
  assert.equal(song.bpm, 100);
  assert.deepEqual(song.notes.map(n => n.start), [0, 1, 2, 3]);
  assert.deepEqual(song.warnings, []);
});

test("compound meters: 6/8, 9/8, 12/8 are 3, 4.5 and 6 quarter notes per bar", () => {
  for (const [num, den, bpb] of [[6, 8, 3], [9, 8, 4.5], [12, 8, 6], [3, 4, 3], [2, 2, 4], [4, 4, 4], [5, 4, 5], [3, 8, 1.5]]) {
    const parsed = parseMidi(smf([[tsig(0, num, den), end], [...run(8), end]]));
    const song = midiToSong(parsed, {});
    assert.equal(song.beatsPerBar, bpb, `${num}/${den}`);
    assert.equal(!!song.compound, den === 8 && num >= 6, `${num}/${den} compound flag`);
  }
  assert.equal(meterInfo(undefined).beatsPerBar, 4);
  assert.equal(meterInfo({ num: 6, den: 8 }).label, "6/8");
});

test("a time signature change is reported", () => {
  const parsed = parseMidi(smf([[tsig(0, 4, 4), tsig(1920, 3, 4), end], [...run(8), end]]));
  assert.ok(midiToSong(parsed, {}).warnings.some(w => /change de mesure/.test(w)));
});

test("leading empty bars are dropped", () => {
  const mel = [on(4 * 480 * 2, 69), off(480, 69), on(0, 71), off(480, 71), end];   // starts at bar 3
  const song = midiToSong(parseMidi(smf([mel])), {});
  assert.equal(song.notes[0].start, 0);
  assert.equal(song.notes.length, 2);
});

test("truncated file: keeps what was read, warns; nothing readable -> French error", () => {
  const full = smf([[tempo(0, 500000), end], [...run(40), end]]);
  const cut = full.slice(0, full.length - 120);
  const song = midiToSong(parseMidi(cut), {});
  assert.ok(song.notes.length > 10 && song.notes.length < 40);
  assert.ok(song.warnings.some(w => /incomplet/.test(w)));
  assert.throws(() => parseMidi(full.slice(0, 20)), /tronqué|pas un fichier MIDI/);
  const headerOnly = full.slice(0, 14);
  assert.throws(() => parseMidi(headerOnly), /MIDI/);
  // cut right after the first note-on of the only track
  const tiny = smf([[on(0, 60), off(480, 60), end]]);
  assert.throws(() => parseMidi(tiny.slice(0, 22)), /tronqué/);
});

test("dangling and re-triggered notes are closed, not lost", () => {
  const mel = [on(0, 60), on(480, 60), on(480, 62), [0, 0xff, 0x2f, 0]];            // never released
  const parsed = parseMidi(smf([mel]));
  assert.equal(parsed.tracks[0].notes.length, 3);
  assert.ok(parsed.tracks[0].notes.every(n => n.durTick >= 1));
});

test("zero-length notes are ignored; only-zero-length gives a friendly error", () => {
  const mix = [on(0, 60), off(0, 60), on(0, 62), off(480, 62), on(0, 64), off(480, 64), end];
  const song = midiToSong(parseMidi(smf([mix])), {});
  assert.deepEqual(song.notes.map(n => n.midi), [62, 64]);
  const zero = [on(0, 60), off(0, 60), on(0, 62), off(0, 62), end];
  assert.throws(() => midiToSong(parseMidi(smf([zero])), {}), /aucune note jouable/);
});

test("huge note counts: friendly French error, no stack overflow", () => {
  const events = [];
  for (let i = 0; i < MAX_NOTES + 500; i++) events.push(on(0, 60 + (i % 24)), off(10, 60 + (i % 24)));
  events.push(end);
  assert.throws(() => parseMidi(smf([events], 480)), err => /trop de notes/.test(err.message) && !/call stack|Maximum/i.test(err.message));
  // the summary helpers use loops, so even an enormous synthetic track is fine
  const notes = Array.from({ length: 400000 }, (_, i) => ({ midi: 55 + (i % 40), startTick: i, durTick: 1 }));
  const info = describeTracks({ tracks: [{ index: 0, name: "big", notes }] });
  assert.equal(info[0].min, 55);
  assert.equal(info[0].max, 94);
});

test("long files are cut to a playable section on a bar line, with a warning", () => {
  const events = [];
  const N = PLAYABLE_NOTES + 1500;
  for (let i = 0; i < N; i++) events.push(on(0, 60 + (i % 12)), off(240, 60 + (i % 12)));     // eighth notes
  events.push(end);
  const parsed = parseMidi(smf([events], 480));
  const song = midiToSong(parsed, {});
  assert.ok(song.truncated);
  assert.ok(song.notes.length <= PLAYABLE_NOTES && song.notes.length > PLAYABLE_NOTES - 20);
  assert.equal(song.notes.length % 8, 0, "ends on a whole bar (8 eighths)");
  assert.ok(song.warnings.some(w => /très long/.test(w)));
  assert.ok(Number.isInteger(song.totalBeats / song.beatsPerBar));
  assert.equal(midiToSong(parsed, { maxNotes: 100000 }).truncated, undefined);
});

test("invalid headers", () => {
  assert.throws(() => parseMidi(new Uint8Array(0)), /MIDI/);
  assert.throws(() => parseMidi(null), /MIDI/);
  const base = smf([[...run(4), end]]);
  const smpte = Uint8Array.from(base); smpte[12] = 0xe7; smpte[13] = 0x28;
  assert.throws(() => parseMidi(smpte), /SMPTE/);
  const zero = Uint8Array.from(base); zero[12] = 0; zero[13] = 0;
  assert.throws(() => parseMidi(zero), /invalide/);
  const f2 = Uint8Array.from(base); f2[9] = 2;
  assert.throws(() => parseMidi(f2), /format 2/);
  const bad = Uint8Array.from(base); bad[23] = 0x40;                       // first event: data byte with no running status
  assert.throws(() => parseMidi(bad), /corrompu|MIDI/);
});

test("percussion notes do not count towards the note cap", () => {
  const events = [];
  for (let i = 0; i < MAX_NOTES + 500; i++) events.push(on(0, 36, 100, 9), off(1, 36, 9));
  for (let i = 0; i < 40; i++) events.push(on(0, 69 + (i % 5)), off(240, 69 + (i % 5)));
  events.push(end);
  const song = midiToSong(parseMidi(smf([events], 480, 0)), {});
  assert.equal(song.notes.length, 40);
});

test("nonsense time signatures are ignored, out-of-range tempos are clamped with a warning", () => {
  const weird = [[0, 0xff, 0x58, 4, 4, 200, 24, 8], end];
  const song = midiToSong(parseMidi(smf([weird, [...run(8), end]])), {});
  assert.equal(song.beatsPerBar, 4);
  const fast = midiToSong(parseMidi(smf([[tempo(0, 150000), end], [...run(8), end]])), {});   // 400 bpm
  assert.equal(fast.bpm, 300);
  assert.ok(fast.warnings.some(w => /hors limites/.test(w)));
});
