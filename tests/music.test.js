import test from "node:test";
import assert from "node:assert/strict";
import {
  midiToFreq, freqToMidi, centsBetween, centsFromMidi, midiToName, nearestNote,
  suggestFingering, buildScale, withRoundTrip, SCALE_PROGRAMS,
} from "../js/core/music.js";

test("A4 is 440 Hz and octaves double", () => {
  assert.equal(midiToFreq(69), 440);
  assert.ok(Math.abs(midiToFreq(81) - 880) < 1e-9);
  assert.ok(Math.abs(midiToFreq(69, 442) - 442) < 1e-9);
});

test("freqToMidi inverts midiToFreq", () => {
  for (const m of [55, 62, 69, 76, 88]) assert.ok(Math.abs(freqToMidi(midiToFreq(m)) - m) < 1e-9);
});

test("cents math", () => {
  assert.ok(Math.abs(centsBetween(880, 440) - 1200) < 1e-9);
  assert.ok(Math.abs(centsFromMidi(midiToFreq(69) * Math.pow(2, 10 / 1200), 69) - 10) < 1e-6);
});

test("French note names", () => {
  assert.equal(midiToName(69).display, "La4");
  assert.equal(midiToName(66).display, "Fa♯4");
  assert.equal(midiToName(55).display, "Sol3");
  assert.equal(midiToName(60).name, "Do");
});

test("nearestNote reports deviation", () => {
  const n = nearestNote(midiToFreq(69) * Math.pow(2, 20 / 1200));
  assert.equal(n.midi, 69);
  assert.ok(Math.abs(n.cents - 20) < 1e-6);
});

test("first-position fingering hints", () => {
  assert.deepEqual(pick(suggestFingering(55)), { string: "Sol", finger: 0 }); // open G
  assert.deepEqual(pick(suggestFingering(69)), { string: "La", finger: 0 });  // open A
  assert.deepEqual(pick(suggestFingering(71)), { string: "La", finger: 1 });  // B on A string
  assert.deepEqual(pick(suggestFingering(64)), { string: "Ré", finger: 1 });  // E on D string
  assert.equal(suggestFingering(40), null);                                    // below the violin
  assert.equal(suggestFingering(95), null);                                    // far above first position
  function pick(x) { return { string: x.string, finger: x.finger }; }
});

test("scale programs add one sharp per level", () => {
  assert.equal(SCALE_PROGRAMS.length, 5);
  const s0 = buildScale(0), s1 = buildScale(1), s4 = buildScale(4);
  assert.equal(s0.midi.length, 17);
  assert.equal(s0.midi[0], 55);
  assert.equal(s1.midi[6], 66);      // Fa -> Fa#
  assert.equal(s4.midi[0], 56);      // Sol -> Sol#
  assert.equal(s4.midi[4], 63);      // Ré -> Ré#
});

test("round trip descends without repeating the top note", () => {
  const s = withRoundTrip(buildScale(0));
  assert.equal(s.midi.length, 17 + 16);
  assert.equal(s.midi[16], 83);
  assert.equal(s.midi[17], 81);
  assert.equal(s.midi[s.midi.length - 1], 55);
  assert.equal(s.string.length, s.midi.length);
  assert.equal(s.finger.length, s.midi.length);
});
