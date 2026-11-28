// Song model for the "Jouer" mode. A song is a monophonic melody:
//   { id, title, composer?, bpm, beatsPerBar, notes:[{midi,start,dur}], ... }
// with `start`/`dur` in quarter-note beats. Rests are simply gaps.

import { buildScale, withRoundTrip, VIOLIN_LOWEST_MIDI } from "../core/music.js";

const LETTER = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };

/** "F#4" / "Bb3" / "C5" -> MIDI number (C4 = 60). Returns null when invalid. */
export function noteNameToMidi(name) {
  const m = /^([A-Ga-g])([#b♯♭]?)(-?\d)$/.exec(name.trim());
  if (!m) return null;
  let pc = LETTER[m[1].toUpperCase()];
  if (m[2] === "#" || m[2] === "♯") pc += 1;
  if (m[2] === "b" || m[2] === "♭") pc -= 1;
  return (Number(m[3]) + 1) * 12 + pc;
}

/**
 * Compact melody notation, one token per note: `NAME:beats`, `r:beats` for a rest.
 *   parseMelody("G4:1 A4:1 r:1 B4:0.5 | C5:2")
 * "|" is a cosmetic bar line and ignored. Throws on a malformed token so that
 * authoring mistakes in the built-in library are caught by the tests.
 */
export function parseMelody(text) {
  const notes = [];
  let t = 0;
  for (const token of text.trim().split(/\s+/)) {
    if (!token || token === "|") continue;
    const [name, durStr] = token.split(":");
    const dur = durStr?.includes("/") ? Number(durStr.split("/")[0]) / Number(durStr.split("/")[1]) : Number(durStr);
    if (!(dur > 0) || !Number.isFinite(dur)) throw new Error(`Durée invalide dans « ${token} »`);
    if (name.toLowerCase() === "r") { t += dur; continue; }
    const midi = noteNameToMidi(name);
    if (midi == null) throw new Error(`Note invalide « ${token} »`);
    notes.push({ midi, start: t, dur });
    t += dur;
  }
  return { notes, totalBeats: t };
}

/** Validate and normalise a song object (sorted, no overlaps, sane values). */
export function normalizeSong(raw) {
  if (!raw || !Array.isArray(raw.notes)) throw new Error("Morceau invalide : pas de notes.");
  const notes = raw.notes
    .filter(n => Number.isFinite(n.midi) && Number.isFinite(n.start) && n.dur > 0)
    .map(n => ({ midi: Math.round(n.midi), start: Math.max(0, n.start), dur: n.dur }))
    .sort((a, b) => a.start - b.start || b.midi - a.midi);
  // monophonic: a note ends where the next one begins
  for (let i = 0; i < notes.length - 1; i++) {
    const room = notes[i + 1].start - notes[i].start;
    if (room > 0 && notes[i].dur > room) notes[i].dur = room;
  }
  const clean = notes.filter(n => n.dur > 1e-6);
  if (!clean.length) throw new Error("Morceau invalide : aucune note jouable.");
  const bpm = clamp(raw.bpm || 90, 20, 300);
  const beatsPerBar = raw.beatsPerBar > 0 ? raw.beatsPerBar : 4;
  const last = clean[clean.length - 1];
  return {
    id: raw.id ?? "custom",
    title: raw.title ?? "Sans titre",
    composer: raw.composer ?? "",
    category: raw.category ?? "",
    level: raw.level ?? 1,
    source: raw.source ?? "",
    license: raw.license ?? "",
    bpm,
    beatsPerBar,
    notes: clean,
    warnings: Array.isArray(raw.warnings) ? raw.warnings : [],
    totalBeats: Math.max(raw.totalBeats ?? 0, last.start + last.dur),
  };
}

function clamp(v, lo, hi) { return Math.min(hi, Math.max(lo, v)); }

export function songRange(song) {
  let min = Infinity, max = -Infinity;
  for (const n of song.notes) { min = Math.min(min, n.midi); max = Math.max(max, n.midi); }
  return { min, max };
}

export function barCount(song) { return Math.max(1, Math.ceil(song.totalBeats / song.beatsPerBar - 1e-9)); }

export function transposeSong(song, semitones) {
  return { ...song, notes: song.notes.map(n => ({ ...n, midi: n.midi + semitones })) };
}

/** Notes below the violin's open G, which the player simply cannot play. */
export function unplayableNotes(song) {
  return song.notes.filter(n => n.midi < VIOLIN_LOWEST_MIDI).length;
}

/** Suggest an octave shift (multiple of 12) that brings a song into violin range. */
export function suggestOctaveShift(song) {
  const { min, max } = songRange(song);
  let shift = 0;
  while (min + shift < VIOLIN_LOWEST_MIDI && max + shift + 12 <= 100) shift += 12;
  return shift;
}

/**
 * Fold the few notes that fall outside the violin's range back by whole octaves
 * (rather than refusing the piece): below open G up, above E7 down.
 * Returns the song and how many notes were moved.
 */
export function foldIntoRange(song) {
  let folded = 0;
  const notes = song.notes.map(n => {
    let m = n.midi;
    while (m < VIOLIN_LOWEST_MIDI) m += 12;
    while (m > 100) m -= 12;
    if (m !== n.midi) folded++;
    return m === n.midi ? n : { ...n, midi: m };
  });
  return { song: folded ? { ...song, notes } : song, folded };
}

export function secondsPerBeat(bpm, speed = 1) { return 60 / (bpm * speed); }

/** The practice scale of a program as a playable song (2 notes per beat feels like a scale exercise). */
export function songFromScale(sharps, { roundTrip = true, bpm = 72 } = {}) {
  const scale = roundTrip ? withRoundTrip(buildScale(sharps)) : buildScale(sharps);
  return normalizeSong({
    id: `scale-${sharps}${roundTrip ? "" : "-up"}`,
    title: `Gamme – ${sharps} dièse${sharps > 1 ? "s" : ""}`,
    category: "Gammes",
    level: 1 + sharps,
    bpm,
    beatsPerBar: 4,
    notes: scale.midi.map((midi, i) => ({ midi, start: i, dur: 1 })),
    source: "Générée par l'application",
    license: "libre",
  });
}
