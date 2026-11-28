// Standard MIDI File (SMF) reader + melody extraction.
// Handles format 0/1, running status, meta events (tempo, time signature, track
// name) and note-on with velocity 0 acting as note-off. No dependencies.

import { normalizeSong } from "./song.js";
import { VIOLIN_LOWEST_MIDI } from "../core/music.js";

class Reader {
  constructor(bytes) { this.b = bytes; this.p = 0; }
  u8() { if (this.p >= this.b.length) throw new Error("Fichier MIDI tronqué."); return this.b[this.p++]; }
  u16() { return (this.u8() << 8) | this.u8(); }
  u32() { return ((this.u8() << 24) | (this.u8() << 16) | (this.u8() << 8) | this.u8()) >>> 0; }
  vlq() { let v = 0, c; do { c = this.u8(); v = (v << 7) | (c & 0x7f); } while (c & 0x80); return v >>> 0; }
  str(n) { let s = ""; for (let i = 0; i < n; i++) s += String.fromCharCode(this.u8()); return s; }
}

/** @param {Uint8Array} bytes */
export function parseMidi(bytes) {
  const r = new Reader(bytes);
  if (r.str(4) !== "MThd") throw new Error("Ce fichier n'est pas un fichier MIDI.");
  const headerLen = r.u32();
  const format = r.u16(), trackCount = r.u16(), division = r.u16();
  r.p += Math.max(0, headerLen - 6);
  if (division & 0x8000) throw new Error("Les fichiers MIDI en temps SMPTE ne sont pas pris en charge.");
  const ppq = division;

  const tempos = [];     // {tick, usPerBeat}
  const timeSigs = [];   // {tick, num, den}
  const tracks = [];

  for (let ti = 0; ti < trackCount; ti++) {
    if (r.p >= bytes.length) break;
    const id = r.str(4);
    const len = r.u32();
    const end = Math.min(bytes.length, r.p + len);
    if (id !== "MTrk") { r.p = end; continue; }

    let tick = 0, running = 0, name = "";
    const open = new Map(); // key = channel*128+note -> {start, vel}
    const notes = [];
    while (r.p < end) {
      tick += r.vlq();
      let status = r.u8();
      if (status < 0x80) { r.p--; status = running; } else if (status < 0xf0) running = status;
      if (status === 0xff) {
        const type = r.u8(), mlen = r.vlq();
        const start = r.p;
        if (type === 0x03) name = r.str(mlen);
        else if (type === 0x51 && mlen === 3) tempos.push({ tick, usPerBeat: (r.u8() << 16) | (r.u8() << 8) | r.u8() });
        else if (type === 0x58 && mlen >= 2) timeSigs.push({ tick, num: r.u8(), den: Math.pow(2, r.u8()) });
        r.p = start + mlen;
        if (type === 0x2f) break;
      } else if (status === 0xf0 || status === 0xf7) {
        r.p += r.vlq();
      } else {
        const kind = status & 0xf0, ch = status & 0x0f;
        const a = r.u8();
        const b = (kind === 0xc0 || kind === 0xd0) ? 0 : r.u8();
        if (kind === 0x90 && b > 0) {
          open.set(ch * 128 + a, { start: tick, vel: b });
        } else if (kind === 0x80 || (kind === 0x90 && b === 0)) {
          const o = open.get(ch * 128 + a);
          if (o) { notes.push({ midi: a, startTick: o.start, durTick: Math.max(1, tick - o.start), vel: o.vel, channel: ch }); open.delete(ch * 128 + a); }
        }
      }
    }
    r.p = end;
    notes.sort((x, y) => x.startTick - y.startTick || y.midi - x.midi);
    tracks.push({ index: tracks.length, name: name.trim(), notes });
  }
  tempos.sort((a, b) => a.tick - b.tick);
  return { format, ppq, tracks, tempos, timeSigs };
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
      const midis = t.notes.map(n => n.midi);
      const starts = new Map();
      t.notes.forEach(n => starts.set(n.startTick, (starts.get(n.startTick) || 0) + 1));
      const inRange = midis.filter(m => m >= VIOLIN_LOWEST_MIDI && m <= 100).length / midis.length;
      return {
        index: t.index,
        name: t.name || `Piste ${t.index + 1}`,
        noteCount: t.notes.length,
        min: Math.min(...midis),
        max: Math.max(...midis),
        polyphony: t.notes.length / starts.size,
        inRange,
      };
    });
}

/** Pick the track most likely to be the violin / lead melody. */
export function pickMelodyTrack(parsed) {
  const info = describeTracks(parsed);
  if (!info.length) throw new Error("Ce fichier MIDI ne contient aucune note.");
  const named = info.find(t => /violin|violon|vln|fiddle/i.test(t.name));
  if (named) return named.index;
  // melodic: mostly monophonic, mostly in violin range, lots of notes
  const scored = info.map(t => ({ t, s: t.noteCount * (t.inRange ** 2) / (1 + (t.polyphony - 1) * 2) }));
  scored.sort((a, b) => b.s - a.s);
  return scored[0].t.index;
}

/**
 * Convert a parsed MIDI file to a Song. `bpm`/`beatsPerBar` come from the first
 * tempo / time-signature event (tempo changes inside the piece are flattened).
 */
export function midiToSong(parsed, { trackIndex, title = "Morceau importé", id = "import", extra = {} } = {}) {
  const idx = trackIndex ?? pickMelodyTrack(parsed);
  const track = parsed.tracks[idx];
  if (!track) throw new Error("Piste MIDI introuvable.");
  const line = skyline(track.notes, parsed.ppq);
  const usPerBeat = parsed.tempos[0]?.usPerBeat ?? 500000;
  const ts = parsed.timeSigs[0];
  const beatsPerBar = ts ? ts.num * (4 / ts.den) : 4;
  // 6/8 etc. are felt in dotted-quarter beats: keep bars faithful in quarter notes
  const first = line[0]?.startTick ?? 0;
  const barTicks = beatsPerBar * parsed.ppq;
  const offset = Math.floor(first / barTicks) * barTicks; // drop leading empty bars
  return normalizeSong({
    id, title,
    bpm: 60_000_000 / usPerBeat,
    beatsPerBar,
    notes: line.map(n => ({ midi: n.midi, start: (n.startTick - offset) / parsed.ppq, dur: n.durTick / parsed.ppq })),
    ...extra,
  });
}
