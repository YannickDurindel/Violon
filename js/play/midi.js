// Standard MIDI File (SMF) reader + melody extraction.
// Handles format 0/1, running status, meta events (tempo map, time signature,
// track name) and note-on with velocity 0 acting as note-off. No dependencies.
//
// Robustness rules (the file comes from the user's disk):
//  - every failure is a short French message, never an engine error;
//  - the percussion channel (10, i.e. index 9) is dropped;
//  - a track holding several channels (typical of format 0) is split per channel;
//  - a truncated file keeps whatever was read before the cut;
//  - no spread of huge arrays (`Math.min(...x)`), and the note count is capped.

import { normalizeSong } from "./song.js";
import { VIOLIN_LOWEST_MIDI } from "../core/music.js";

export const MAX_FILE_BYTES = 8 * 1024 * 1024;
export const MAX_NOTES = 20000;          // hard cap while parsing (whole file)
export const PLAYABLE_NOTES = 3000;      // above this, only the first section is kept
const PERCUSSION_CHANNEL = 9;

class Reader {
  constructor(bytes) { this.b = bytes; this.p = 0; }
  u8() { if (this.p >= this.b.length) throw new TruncatedError(); return this.b[this.p++]; }
  u16() { return (this.u8() << 8) | this.u8(); }
  u32() { return ((this.u8() << 24) | (this.u8() << 16) | (this.u8() << 8) | this.u8()) >>> 0; }
  vlq() { let v = 0, c, n = 0; do { c = this.u8(); v = (v * 128) + (c & 0x7f); if (++n > 5) throw new Error("Fichier MIDI corrompu."); } while (c & 0x80); return v; }
  str(n) { let s = ""; for (let i = 0; i < n; i++) s += String.fromCharCode(this.u8()); return s; }
}
class TruncatedError extends Error { constructor() { super("Fichier MIDI tronqué."); } }

/** @param {Uint8Array} bytes */
export function parseMidi(bytes) {
  if (!bytes || typeof bytes.length !== "number" || bytes.length < 14) throw new Error("Ce fichier n'est pas un fichier MIDI.");
  if (bytes.length > MAX_FILE_BYTES) throw new Error("Ce fichier MIDI est trop volumineux (8 Mo maximum).");
  const r = new Reader(bytes);
  if (r.str(4) !== "MThd") throw new Error("Ce fichier n'est pas un fichier MIDI.");
  const headerLen = r.u32();
  const format = r.u16(), trackCount = r.u16(), division = r.u16();
  r.p += Math.max(0, headerLen - 6);
  if (division & 0x8000) throw new Error("Les fichiers MIDI en temps SMPTE ne sont pas pris en charge.");
  if (division === 0) throw new Error("Fichier MIDI invalide (résolution nulle).");
  if (format > 1) throw new Error("Les fichiers MIDI de format 2 ne sont pas pris en charge.");
  const ppq = division;

  const tempos = [];     // {tick, usPerBeat}
  const timeSigs = [];   // {tick, num, den}
  const tracks = [];
  let noteTotal = 0, truncated = false;

  for (let ti = 0; ti < trackCount; ti++) {
    if (r.p >= bytes.length) { truncated = ti < trackCount; break; }
    let id, len;
    try { id = r.str(4); len = r.u32(); } catch { truncated = true; break; }
    const end = Math.min(bytes.length, r.p + len);
    if (r.p + len > bytes.length) truncated = true;
    if (id !== "MTrk") { r.p = end; continue; }

    let tick = 0, running = 0, name = "";
    const open = new Map(); // key = channel*128+note -> {start, vel}
    const notes = [];
    const close = (key, at) => {
      const o = open.get(key);
      if (!o) return;
      open.delete(key);
      notes.push({ midi: key & 127, startTick: o.start, durTick: Math.max(1, at - o.start), vel: o.vel, channel: key >> 7 });
      if (key >> 7 !== PERCUSSION_CHANNEL && ++noteTotal > MAX_NOTES) throw new Error(`Ce fichier MIDI contient trop de notes (plus de ${MAX_NOTES.toLocaleString("fr-FR")}). Utilisez un extrait plus court.`);
    };
    try {
      while (r.p < end) {
        tick += r.vlq();
        let status = r.u8();
        if (status < 0x80) {
          if (!running) throw new Error("Fichier MIDI corrompu.");
          r.p--; status = running;
        } else if (status < 0xf0) running = status;
        if (status === 0xff) {
          const type = r.u8(), mlen = r.vlq();
          const start = r.p;
          if (type === 0x03) name = r.str(Math.min(mlen, 200));
          else if (type === 0x51 && mlen === 3) {
            const us = (r.u8() << 16) | (r.u8() << 8) | r.u8();
            if (us > 0) tempos.push({ tick, usPerBeat: us });
          } else if (type === 0x58 && mlen >= 2) {
            const num = r.u8(), exp = r.u8();
            if (num >= 1 && exp <= 6) timeSigs.push({ tick, num, den: 2 ** exp });     // ignore nonsense meters
          }
          r.p = start + mlen;
          if (type === 0x2f) break;
        } else if (status === 0xf0 || status === 0xf7) {
          r.p += r.vlq();
        } else {
          const kind = status & 0xf0, ch = status & 0x0f;
          const a = r.u8();
          const b = (kind === 0xc0 || kind === 0xd0) ? 0 : r.u8();
          const key = ch * 128 + a;
          if (kind === 0x90 && b > 0) {
            if (open.has(key)) close(key, tick);           // retriggered while still sounding
            open.set(key, { start: tick, vel: b });
          } else if (kind === 0x80 || (kind === 0x90 && b === 0)) {
            close(key, tick);
          }
        }
      }
    } catch (e) {
      if (!(e instanceof TruncatedError)) throw e;
      truncated = true;
    }
    for (const key of [...open.keys()]) close(key, tick);  // notes never released
    r.p = end;

    // one logical track per melodic channel; percussion is never a melody
    const byChannel = new Map();
    for (const n of notes) {
      if (n.channel === PERCUSSION_CHANNEL) continue;
      if (!byChannel.has(n.channel)) byChannel.set(n.channel, []);
      byChannel.get(n.channel).push(n);
    }
    const sort = list => list.sort((x, y) => x.startTick - y.startTick || y.midi - x.midi);
    if (byChannel.size <= 1) {
      tracks.push({ index: tracks.length, name: name.trim(), notes: sort([...byChannel.values()][0] ?? []) });
    } else {
      for (const [ch, list] of [...byChannel.entries()].sort((a, b) => a[0] - b[0])) {
        const base = name.trim() || `Piste ${ti + 1}`;
        tracks.push({ index: tracks.length, name: `${base} (canal ${ch + 1})`, notes: sort(list) });
      }
    }
  }
  if (truncated && !tracks.some(t => t.notes.length)) throw new Error("Fichier MIDI tronqué.");
  tempos.sort((a, b) => a.tick - b.tick);
  timeSigs.sort((a, b) => a.tick - b.tick);
  return { format, ppq, tracks, tempos, timeSigs, truncated };
}

/**
 * Reduce a (possibly polyphonic) note list to a single melody line: at each
 * onset keep the highest note ("skyline"), and cut a note short when the next
 * one begins. Very short notes (grace notes / noise) are dropped.
 */
export function skyline(notes, ppq, minBeats = 1 / 16) {
  const byStart = new Map();
  for (const n of notes) {
    const cur = byStart.get(n.startTick);
    if (!cur || n.midi > cur.midi) byStart.set(n.startTick, n);
  }
  const line = [...byStart.values()].sort((a, b) => a.startTick - b.startTick);
  const out = [];
  for (let i = 0; i < line.length; i++) {
    const n = { ...line[i] };
    const next = line[i + 1];
    if (next && n.startTick + n.durTick > next.startTick) n.durTick = next.startTick - n.startTick;
    if (n.durTick / ppq >= minBeats) out.push(n);
  }
  return out;
}

/** Summarise every track so the UI can offer a choice (and we can pick a sensible default). */
export function describeTracks(parsed) {
  return parsed.tracks
    .filter(t => t.notes.length > 0)
    .map(t => {
      let min = Infinity, max = -Infinity, inRangeCount = 0;
      const starts = new Set();
      for (const n of t.notes) {
        if (n.midi < min) min = n.midi;
        if (n.midi > max) max = n.midi;
        if (n.midi >= VIOLIN_LOWEST_MIDI && n.midi <= 100) inRangeCount++;
        starts.add(n.startTick);
      }
      return {
        index: t.index,
        name: t.name || `Piste ${t.index + 1}`,
        noteCount: t.notes.length,
        min, max,
        polyphony: t.notes.length / starts.size,
        inRange: inRangeCount / t.notes.length,
      };
    });
}

/** Pick the track most likely to be the violin / lead melody. */
export function pickMelodyTrack(parsed) {
  const info = describeTracks(parsed);
  if (!info.length) throw new Error("Ce fichier MIDI ne contient aucune note jouable (percussions seules ?).");
  const named = info.find(t => /violin|violon|vln|fiddle/i.test(t.name));
  if (named) return named.index;
  // melodic: mostly monophonic, mostly in violin range, lots of notes
  const scored = info.map(t => ({ t, s: t.noteCount * (t.inRange ** 2) / (1 + (t.polyphony - 1) * 2) }));
  scored.sort((a, b) => b.s - a.s);
  return scored[0].t.index;
}

/** Ticks -> seconds through a tempo map (sorted by tick). */
export function makeTickClock(tempos, ppq) {
  const segs = [];       // {tick, sec, usPerBeat}
  let sec = 0, last = { tick: 0, usPerBeat: 500000 };
  segs.push({ tick: 0, sec: 0, usPerBeat: 500000 });
  for (const t of tempos) {
    if (t.tick === 0) { segs[0].usPerBeat = t.usPerBeat; last = segs[0]; continue; }
    sec = last.sec + ((t.tick - last.tick) / ppq) * (last.usPerBeat / 1e6);
    last = { tick: t.tick, sec, usPerBeat: t.usPerBeat };
    segs.push(last);
  }
  return tick => {
    let s = segs[0];
    for (let i = segs.length - 1; i >= 0; i--) if (segs[i].tick <= tick) { s = segs[i]; break; }
    return s.sec + ((tick - s.tick) / ppq) * (s.usPerBeat / 1e6);
  };
}

/**
 * Beats per bar, in quarter notes. Compound meters (6/8, 9/8, 12/8) are felt in
 * dotted quarters but a bar is still num*4/den quarters long (6/8 -> 3).
 */
export function meterInfo(ts) {
  if (!ts) return { beatsPerBar: 4, compound: false, label: "4/4" };
  const { num, den } = ts;
  const beatsPerBar = num * (4 / den);
  const compound = den >= 8 && num >= 6 && num % 3 === 0;
  return { beatsPerBar: beatsPerBar > 0 ? beatsPerBar : 4, compound, label: `${num}/${den}` };
}

/**
 * Convert a parsed MIDI file to a Song.
 * - the tempo map is honoured: note times are computed in real seconds, then
 *   expressed in beats of one constant `bpm` (the average tempo of the melody),
 *   so the rhythm stays right when the original speeds up or slows down;
 * - `beatsPerBar` comes from the first time signature (compound meters ok);
 * - a long file is cut to its first `maxNotes` notes (whole bars);
 * - `song.warnings` lists everything that was simplified.
 */
export function midiToSong(parsed, { trackIndex, title = "Morceau importé", id = "import", extra = {}, maxNotes = PLAYABLE_NOTES } = {}) {
  const idx = trackIndex ?? pickMelodyTrack(parsed);
  const track = parsed.tracks[idx];
  if (!track) throw new Error("Piste MIDI introuvable.");
  let line = skyline(track.notes, parsed.ppq);
  if (!line.length) throw new Error("Cette piste MIDI ne contient aucune note jouable.");
  const warnings = [];
  if (parsed.truncated) warnings.push("Fichier MIDI incomplet : la fin du morceau est manquante.");

  const meter = meterInfo(parsed.timeSigs[0]);
  const { beatsPerBar } = meter;
  if (parsed.timeSigs.some(t => t.num !== parsed.timeSigs[0].num || t.den !== parsed.timeSigs[0].den)) {
    warnings.push("Le morceau change de mesure : seule la première est utilisée.");
  }

  const first = line[0].startTick;
  const barTicks = beatsPerBar * parsed.ppq;
  const offset = Math.floor(first / barTicks + 1e-9) * barTicks;        // drop leading empty bars

  // long file: keep the first section, ending on a bar line
  let truncatedAt = null;
  if (line.length > maxNotes) {
    const cut = line[maxNotes].startTick;
    const barEnd = offset + Math.max(1, Math.floor((cut - offset) / barTicks)) * barTicks;
    line = line.filter(n => n.startTick < barEnd);
    truncatedAt = line.length;
    warnings.push(`Morceau très long : seules les ${truncatedAt} premières notes sont jouables.`);
  }

  // tempo handling
  const lastTick = line.reduce((m, n) => Math.max(m, n.startTick + n.durTick), 0);
  // tempo in force at the start of the melody, plus every change inside it
  const atStart = [...parsed.tempos].reverse().find(t => t.tick <= offset)?.usPerBeat ?? parsed.tempos.find(t => t.tick <= offset)?.usPerBeat ?? 500000;
  const inside = parsed.tempos.filter(t => t.tick > offset && t.tick < lastTick).map(t => t.usPerBeat);
  const distinct = new Set([atStart, ...inside]);
  let bpm, toBeat;
  if (distinct.size <= 1) {
    bpm = 60_000_000 / atStart;
    toBeat = tick => (tick - offset) / parsed.ppq;
  } else {
    const clock = makeTickClock(parsed.tempos, parsed.ppq);
    const secs = clock(lastTick) - clock(offset);
    const beats = (lastTick - offset) / parsed.ppq;
    const raw = secs > 0 ? (beats * 60) / secs : 120;
    bpm = Math.min(300, Math.max(20, raw));
    toBeat = tick => (clock(tick) - clock(offset)) * bpm / 60;
    warnings.push("Le tempo varie dans le morceau : un tempo moyen est utilisé (le rythme reste fidèle).");
  }

  if (bpm < 20 || bpm > 300) {
    warnings.push(`Tempo d'origine (${Math.round(bpm)} bpm) hors limites : ramené à ${bpm < 20 ? 20 : 300} bpm.`);
  }
  const song = normalizeSong({
    id, title,
    bpm,
    beatsPerBar,
    notes: line.map(n => ({ midi: n.midi, start: toBeat(n.startTick), dur: toBeat(n.startTick + n.durTick) - toBeat(n.startTick) })),
    ...extra,
  });
  song.warnings = warnings;
  if (meter.compound) song.compound = meter.label;
  if (truncatedAt) song.truncated = true;
  return song;
}
