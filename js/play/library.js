// The playable song catalogue: hand-written public-domain melodies (notation),
// real MIDI files, and scales generated from the practice programs.
// Loading is injected (`fetchJson`, `fetchBytes`) so the same code runs in the
// browser and in the tests.

import { parseMelody, normalizeSong, songFromScale, foldIntoRange } from "./song.js";
import { parseMidi, midiToSong } from "./midi.js";
import { SCALE_PROGRAMS } from "../core/music.js";

export const CATEGORIES = ["Gammes", "Débutant", "Folk", "Classique", "Pop & films", "Noël", "Mes fichiers"];

/** Songs whose note data does not match the user's own PDF: the piece opens the PDF strips instead. */
export const DISABLED_SONGS = new Set(["canon-pachelbel"]);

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

// ---------------------------------------------------------------------------
// Full catalogue = generated scales + verified note songs + every piece of the repertoire.
// A piece that has verified notes (data/songs.json, or the optional OCR index data/songs/index.json:
// an array -- or object keyed by pieceId -- of { pieceId, confidence: "auto"|"verified", notation | midi | file })
// opens in the notes view by default and offers "Partition originale (PDF)"; any other piece opens
// the PDF strips (data/strips/<id>.json, built by tools/strips).

const OMR_OK = new Set(["auto", "verified"]);

/** Normalise the optional OCR index into Map(pieceId -> song entry). Unknown shapes give an empty map. */
export function omrSongsFromIndex(index) {
  const out = new Map();
  const rows = Array.isArray(index) ? index : Array.isArray(index?.songs) ? index.songs
    : index && typeof index === "object" ? Object.entries(index).map(([pieceId, v]) => ({ pieceId, ...(typeof v === "object" ? v : { file: v }) })) : [];
  for (const r of rows) {
    const pieceId = r?.pieceId ?? r?.piece;
    if (!pieceId || (r.confidence && !OMR_OK.has(r.confidence))) continue;
    if (!(r.notation || r.midi || r.file)) continue;
    out.set(pieceId, r);
  }
  return out;
}

/** Pure merge (unit-tested): base catalogue + pieces + strips index + OCR songs -> library entries. */
export function mergeCatalog({ base, pieces = [], strips = [], omr = new Map() }) {
  const status = new Map(strips.map(s => [s.id, s]));
  const hasStrips = st => st?.status === "ok" || st?.status === "needs-review";
  const byPieceSong = new Map(pieces.filter(p => p.song && !DISABLED_SONGS.has(p.song)).map(p => [p.song, p]));
  const out = [];
  const linked = new Set();
  for (const e of base) {
    if (DISABLED_SONGS.has(e.id)) continue;
    const p = byPieceSong.get(e.id);
    if (p) { linked.add(p.id); const st = status.get(p.id); out.push({ ...e, pieceId: p.id, hasStrips: hasStrips(st) }); }
    else out.push(e);
  }
  const ids = new Set(out.map(e => e.id));
  for (const p of pieces) {
    if (linked.has(p.id)) continue;
    const st = status.get(p.id);
    const common = { pieceId: p.id, title: p.title, composer: p.composer, category: p.category, level: p.level ?? 3,
      license: p.license === "public" ? "domaine public" : p.license === "cc" ? "CC" : "droits réservés", source: p.source ?? "Mes partitions",
      hasStrips: hasStrips(st) };
    const o = omr.get(p.id);
    const e = o ? { ...o, ...common, id: p.id, omr: true }
      : { ...common, id: p.id, stripsOnly: true, unavailable: hasStrips(st) ? null : (st?.warnings?.[0] || "Partition non disponible en défilement.") };
    if (ids.has(e.id)) continue;
    ids.add(e.id);
    out.push(e);
  }
  return out;
}

/** Catalogue used by the Jouer screen. Missing optional files (strips index, OCR index) are tolerated. */
export async function loadFullCatalog({ fetchJson }) {
  const base = await loadCatalog({ fetchJson });
  const [pieces, strips, omrIdx] = await Promise.all([
    fetchJson("data/pieces.json").catch(() => []),
    fetchJson("data/strips/index.json").catch(() => []),
    fetchJson("data/songs/index.json").catch(() => null),
  ]);
  return mergeCatalog({ base, pieces, strips, omr: omrSongsFromIndex(omrIdx) });
}

const cache = new Map();

/** Resolve a catalogue entry into a normalised, playable Song. */
export async function loadSong(entry, { fetchBytes, fetchJson } = {}) {
  if (cache.has(entry.id)) return cache.get(entry.id);
  let song;
  if (entry.file && !entry.notation && !entry.midi && !entry.generated) {   // OCR song stored as JSON
    const data = await fetchJson(entry.file);
    const parsed = data.notation ? parseMelody(data.notation) : data;
    song = normalizeSong({ ...data, ...entry, notes: parsed.notes, totalBeats: parsed.totalBeats ?? data.totalBeats });
  } else if (entry.generated) {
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

/** Short stable hash (FNV-1a, base 36) so any title -- accents, kanji, emoji -- gets its own id. */
export function stableHash(text) {
  let h = 0x811c9dc5;
  for (const ch of String(text)) {
    h ^= ch.codePointAt(0);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(36);
}

/** Hash of a whole byte array (distinguishes two different files with the same name and size). */
function contentHash(bytes) {
  let h = 0x811c9dc5;
  for (let i = 0; i < bytes.length; i++) { h ^= bytes[i]; h = Math.imul(h, 0x01000193) >>> 0; }
  return h.toString(36);
}

/** Id of an imported file: ASCII slug for readability + hash of the exact title and `salt` (a content fingerprint). */
export function importId(title, salt = 0) {
  const slug = String(title).normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 32);
  return `import-${slug ? slug + "-" : ""}${stableHash(title + "|" + salt)}`;
}

/** Turn an uploaded .mid file into a song (the user picks nothing: we choose the melody track). */
export function songFromMidiFile(bytes, fileName) {
  const parsed = parseMidi(bytes);
  const title = String(fileName ?? "").replace(/\.[^.]+$/, "").replace(/[_-]+/g, " ").trim() || "Morceau importé";
  const song = midiToSong(parsed, { title, id: importId(title, bytes.length + ":" + contentHash(bytes)), extra: { category: "Mes fichiers", source: "Fichier importé" } });
  const fold = foldIntoRange(song);
  return fold.folded ? { ...fold.song, folded: fold.folded } : fold.song;
}

// ---------------------------------------------------------------------------
// Persistence of imported songs (localStorage key `violon.imports`).
//   saveImportedSong(song)  -> { ok, id?, reason? }   never throws
//   loadImportedSong(id)    -> Song | null
//   listImportedSongs()     -> [{ id, title, composer, category, level, bpm, notes, savedAt, imported: true }]
//   deleteImportedSong(id)  -> boolean
// Notes are stored compactly as [midi, start, dur] triplets. The store is
// versioned, size-capped (oldest entries are evicted first) and every read
// tolerates missing, corrupt or foreign data. `storage` is injectable for tests.

export const IMPORTS_KEY = "violon.imports";
export const IMPORTS_VERSION = 1;
export const IMPORTS_MAX_SONGS = 30;
export const IMPORTS_MAX_BYTES = 1_500_000;

function defaultStorage() { try { return globalThis.localStorage ?? null; } catch { return null; } }

function readImports(storage) {
  try {
    const raw = storage?.getItem(IMPORTS_KEY);
    if (!raw) return { v: IMPORTS_VERSION, songs: [] };
    const data = JSON.parse(raw);
    if (!data || data.v !== IMPORTS_VERSION || !Array.isArray(data.songs)) return { v: IMPORTS_VERSION, songs: [] };
    return { v: IMPORTS_VERSION, songs: data.songs.filter(validRecord) };
  } catch { return { v: IMPORTS_VERSION, songs: [] }; }
}

function validRecord(r) {
  return r && typeof r.id === "string" && typeof r.title === "string" && Array.isArray(r.notes) && r.notes.length > 0 &&
    r.notes.every(n => Array.isArray(n) && n.length === 3 && n.every(Number.isFinite));
}

function writeImports(storage, data) {
  const trim = () => { while (data.songs.length > IMPORTS_MAX_SONGS) data.songs.shift(); };
  trim();
  let json = JSON.stringify(data);
  while (json.length > IMPORTS_MAX_BYTES && data.songs.length > 1) { data.songs.shift(); json = JSON.stringify(data); }
  if (json.length > IMPORTS_MAX_BYTES) return false;
  for (let tries = 0; tries < 6; tries++) {
    try { storage.setItem(IMPORTS_KEY, json); return true; }
    catch {                                                  // quota: drop the oldest and retry
      if (data.songs.length <= 1) return false;
      data.songs.shift(); json = JSON.stringify(data);
    }
  }
  return false;
}

function recordFromSong(song) {
  return {
    id: song.id, title: song.title, composer: song.composer ?? "", category: "Mes fichiers",
    level: song.level ?? 1, bpm: song.bpm, beatsPerBar: song.beatsPerBar, totalBeats: song.totalBeats,
    source: song.source ?? "Fichier importé", license: song.license ?? "",
    folded: song.folded ?? 0, warnings: song.warnings ?? [], compound: song.compound ?? "", truncated: !!song.truncated,
    notes: song.notes.map(n => [n.midi, +n.start.toFixed(5), +n.dur.toFixed(5)]),
    savedAt: Date.now(),
  };
}

export function saveImportedSong(song, { storage = defaultStorage() } = {}) {
  if (!storage) return { ok: false, reason: "Stockage indisponible." };
  if (!song?.id || !Array.isArray(song.notes) || !song.notes.length) return { ok: false, reason: "Morceau invalide." };
  const data = readImports(storage);
  data.songs = data.songs.filter(r => r.id !== song.id);
  data.songs.push(recordFromSong(song));
  if (!writeImports(storage, data)) return { ok: false, reason: "Morceau trop volumineux pour être mémorisé." };
  return { ok: true, id: song.id };
}

export function loadImportedSong(id, { storage = defaultStorage() } = {}) {
  const r = readImports(storage).songs.find(x => x.id === id);
  if (!r) return null;
  try {
    const song = normalizeSong({
      ...r, notes: r.notes.map(([midi, start, dur]) => ({ midi, start, dur })),
    });
    song.warnings = Array.isArray(r.warnings) ? r.warnings : [];
    if (r.folded) song.folded = r.folded;
    if (r.compound) song.compound = r.compound;
    if (r.truncated) song.truncated = true;
    return song;
  } catch { return null; }
}

export function listImportedSongs({ storage = defaultStorage() } = {}) {
  return readImports(storage).songs
    .map(r => ({ id: r.id, title: r.title, composer: r.composer, category: "Mes fichiers", level: r.level, bpm: r.bpm, notes: r.notes.length, savedAt: r.savedAt ?? 0, imported: true }))
    .sort((a, b) => b.savedAt - a.savedAt);
}

export function deleteImportedSong(id, { storage = defaultStorage() } = {}) {
  if (!storage) return false;
  const data = readImports(storage);
  const before = data.songs.length;
  data.songs = data.songs.filter(r => r.id !== id);
  if (data.songs.length === before) return false;
  if (writeImports(storage, data)) return true;
  if (!data.songs.length) { try { storage.removeItem(IMPORTS_KEY); return true; } catch { return false; } }
  return false;
}
