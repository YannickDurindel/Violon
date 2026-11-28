// The playable song catalogue: hand-written public-domain melodies (notation),
// real MIDI files, and scales generated from the practice programs.
// Loading is injected (`fetchJson`, `fetchBytes`) so the same code runs in the
// browser and in the tests.

import { parseMelody, normalizeSong, songFromScale, foldIntoRange } from "./song.js";
import { parseMidi, midiToSong } from "./midi.js";
import { SCALE_PROGRAMS } from "../core/music.js";

export const CATEGORIES = ["Gammes", "Débutant", "Folk", "Classique", "Mes fichiers"];

/** Catalogue entries for the generated scales (no network needed). */
export function scaleEntries() {
  return SCALE_PROGRAMS.map(p => ({
    id: `scale-${p.sharps}`, title: `Gamme – ${p.label} (${p.detail})`, composer: "Exercice",
    category: "Gammes", level: 1 + p.sharps, generated: { sharps: p.sharps },
    license: "libre", source: "Générée par l'application",
  }));
}

export async function loadCatalog({ fetchJson }) {
  const list = await fetchJson("data/songs.json");
  return [...scaleEntries(), ...list];
}

const cache = new Map();

/** Resolve a catalogue entry into a normalised, playable Song. */
export async function loadSong(entry, { fetchBytes } = {}) {
  if (cache.has(entry.id)) return cache.get(entry.id);
  let song;
  if (entry.generated) {
    song = songFromScale(entry.generated.sharps, { roundTrip: true, bpm: 72 });
    song = { ...song, id: entry.id, title: entry.title };
  } else if (entry.notation) {
    const { notes, totalBeats } = parseMelody(entry.notation);
    song = normalizeSong({ ...entry, notes, totalBeats });
  } else if (entry.midi) {
    const bytes = await fetchBytes(entry.midi);
    song = midiToSong(parseMidi(bytes), { trackIndex: entry.track, title: entry.title, id: entry.id, extra: {
      composer: entry.composer, category: entry.category, level: entry.level, license: entry.license, source: entry.source,
    } });
  } else throw new Error(`Morceau « ${entry.title} » sans données.`);
  const fold = foldIntoRange(song);            // the catalogue is always playable
  song = fold.folded ? { ...fold.song, folded: fold.folded } : fold.song;
  cache.set(entry.id, song);
  return song;
}

/** Turn an uploaded .mid file into a song (the user picks nothing: we choose the melody track). */
export function songFromMidiFile(bytes, fileName) {
  const parsed = parseMidi(bytes);
  const title = fileName.replace(/\.[^.]+$/, "").replace(/[_-]+/g, " ").trim() || "Morceau importé";
  return midiToSong(parsed, { title, id: "import-" + title.toLowerCase().replace(/\W+/g, "-"), extra: { category: "Mes fichiers", source: "Fichier importé" } });
}
