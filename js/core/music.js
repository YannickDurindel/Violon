// Pure music maths: pitch <-> frequency <-> note names, violin geometry.
// No DOM, no audio — everything here is unit-tested in tests/music.test.js.

export const NOTE_NAMES = ["Do", "Do#", "Ré", "Ré#", "Mi", "Fa", "Fa#", "Sol", "Sol#", "La", "La#", "Si"];
export const A4_DEFAULT = 440;

/** Open strings of the violin, low to high. */
export const OPEN_STRINGS = [
  { name: "Sol", midi: 55 },
  { name: "Ré", midi: 62 },
  { name: "La", midi: 69 },
  { name: "Mi", midi: 76 },
];

export const VIOLIN_LOWEST_MIDI = 55; // G3
export const VIOLIN_HIGHEST_MIDI = 100; // E7, the practical top of the range

export function midiToFreq(midi, a4 = A4_DEFAULT) {
  return a4 * Math.pow(2, (midi - 69) / 12);
}

/** Fractional MIDI number for a frequency (69 = A4). */
export function freqToMidi(freq, a4 = A4_DEFAULT) {
  return 69 + 12 * Math.log2(freq / a4);
}

/** Signed distance in cents from `targetFreq` to `freq`. */
export function centsBetween(freq, targetFreq) {
  return 1200 * Math.log2(freq / targetFreq);
}

/** Cents from the exact pitch of integer MIDI note `midi`. */
export function centsFromMidi(freq, midi, a4 = A4_DEFAULT) {
  return (freqToMidi(freq, a4) - midi) * 100;
}

export function midiToName(midi) {
  const pc = ((Math.round(midi) % 12) + 12) % 12;
  const name = NOTE_NAMES[pc];
  const octave = Math.floor(Math.round(midi) / 12) - 1;
  return { name, octave, display: name.replace("#", "♯") + octave, short: name.replace("#", "♯") };
}

/** Nearest note to a frequency, with the deviation in cents (-50..+50). */
export function nearestNote(freq, a4 = A4_DEFAULT) {
  const exact = freqToMidi(freq, a4);
  const midi = Math.round(exact);
  return { midi, cents: (exact - midi) * 100, ...midiToName(midi) };
}

export function fingerLabel(finger) {
  return finger === 0 ? "à vide" : "doigt " + finger;
}

/**
 * First-position fingering hint for a MIDI note: which string and finger.
 * Semitones above the open string -> finger: 0:open, 1-2:1, 3-4:2, 5-6:3, 7:4.
 * Returns null when the note is outside the first-position hand frame
 * (the app then simply omits the hint rather than guessing a shift).
 */
export function suggestFingering(midi) {
  const candidates = [];
  for (let s = 0; s < OPEN_STRINGS.length; s++) {
    const off = midi - OPEN_STRINGS[s].midi;
    if (off < 0 || off > 7) continue;
    const finger = off === 0 ? 0 : off <= 2 ? 1 : off <= 4 ? 2 : off <= 6 ? 3 : 4;
    candidates.push({ string: OPEN_STRINGS[s].name, stringIndex: s, finger, offset: off });
  }
  if (!candidates.length) return null;
  const open = candidates.find(c => c.finger === 0);
  if (open) return open;
  // otherwise prefer the highest string that keeps the finger within 1-3 (smallest stretch)
  candidates.sort((a, b) => a.finger - b.finger || b.stringIndex - a.stringIndex);
  const comfortable = candidates.filter(c => c.finger <= 3);
  return (comfortable[0] || candidates[0]);
}

// ---- Scale programs (one extra sharp per level), as taught in the app ----

export const SCALE_PROGRAMS = [
  { sharps: 0, label: "0 ♯", detail: "naturelles" },
  { sharps: 1, label: "1 ♯", detail: "+ Fa♯" },
  { sharps: 2, label: "2 ♯", detail: "+ Do♯" },
  { sharps: 3, label: "3 ♯", detail: "+ Sol♯" },
  { sharps: 4, label: "4 ♯", detail: "+ Ré♯" },
];

// 4 strings: open + fingers 1-3 each, plus a 4th finger on the Mi string (Si).
const BASE_MIDI = [55, 57, 59, 60, 62, 64, 65, 67, 69, 71, 72, 74, 76, 77, 79, 81, 83];
const BASE_STRING = ["Sol", "Sol", "Sol", "Sol", "Ré", "Ré", "Ré", "Ré", "La", "La", "La", "La", "Mi", "Mi", "Mi", "Mi", "Mi"];
const BASE_FINGER = [0, 1, 2, 3, 0, 1, 2, 3, 0, 1, 2, 3, 0, 1, 2, 3, 4];

/** The practice "scale" for a program: ascending notes with string and finger. */
export function buildScale(sharps) {
  const raise = new Set();
  if (sharps >= 1) { raise.add(65); raise.add(77); }
  if (sharps >= 2) { raise.add(60); raise.add(72); }
  if (sharps >= 3) { raise.add(55); raise.add(67); raise.add(79); }
  if (sharps >= 4) { raise.add(62); raise.add(74); }
  return {
    midi: BASE_MIDI.map(m => (raise.has(m) ? m + 1 : m)),
    string: BASE_STRING.slice(),
    finger: BASE_FINGER.slice(),
  };
}

/** Ascending scale followed by the descent (top note played once). */
export function withRoundTrip(scale) {
  const n = scale.midi.length;
  const back = arr => arr.slice(0, n - 1).reverse();
  return {
    midi: scale.midi.concat(back(scale.midi)),
    string: scale.string.concat(back(scale.string)),
    finger: scale.finger.concat(back(scale.finger)),
  };
}
