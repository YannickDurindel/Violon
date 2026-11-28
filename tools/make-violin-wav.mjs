// Renders deterministic, violin-like audio as WAV files. Used as the *fake microphone*
// in the Playwright end-to-end tests (Chromium's --use-file-for-fake-audio-capture),
// so the real mic → pitch detection → judging pipeline is exercised without a violin.
//
//   node tools/make-violin-wav.mjs            # writes tests/e2e/fixtures/*.wav
//
// Exported helpers are reused by tests that need a custom signal.

import { mkdirSync, writeFileSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { parseMelody } from "../js/play/song.js";
import { midiToFreq } from "../js/core/music.js";

export const SAMPLE_RATE = 22050;

function prng(seed) { let s = seed >>> 0; return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296) - 0.5; }

/** Render notes [{midi, start, dur}] (seconds) into Float32 samples. */
export function renderNotes(notes, { sr = SAMPLE_RATE, lead = 0, tail = 1, gap = 0.05, detuneCents = 0, vibrato = 8, noise = 0.003, seed = 1 } = {}) {
  const rnd = prng(seed);
  const total = Math.ceil((lead + Math.max(...notes.map(n => n.start + n.dur), 0) + tail) * sr);
  const out = new Float32Array(total);
  for (const n of notes) {
    const f0 = midiToFreq(n.midi) * Math.pow(2, detuneCents / 1200);
    const s0 = Math.floor((lead + n.start) * sr);
    const len = Math.max(1, Math.floor((n.dur - gap) * sr));
    let phase = 0;
    for (let i = 0; i < len && s0 + i < total; i++) {
      const t = i / sr;
      const vib = t > 0.2 ? vibrato * Math.sin(2 * Math.PI * 5.5 * t) : 0;
      phase += (2 * Math.PI * f0 * Math.pow(2, vib / 1200)) / sr;
      let v = 0;
      for (let k = 1; k <= 8; k++) v += Math.sin(k * phase) / (k * 0.9);       // bright, sawtooth-like spectrum
      const att = Math.min(1, t / 0.03), rel = Math.min(1, (len - i) / (0.04 * sr));
      out[s0 + i] += 0.22 * v * att * rel + noise * rnd();
    }
  }
  return out;
}

export function toWav(samples, sr = SAMPLE_RATE) {
  const buf = Buffer.alloc(44 + samples.length * 2);
  const pcm = new Int16Array(buf.buffer, buf.byteOffset + 44, samples.length);   // Buffer.alloc is never pooled: offset 44 is 2-aligned
  buf.write("RIFF", 0); buf.writeUInt32LE(36 + samples.length * 2, 4); buf.write("WAVEfmt ", 8);
  buf.writeUInt32LE(16, 16); buf.writeUInt16LE(1, 20); buf.writeUInt16LE(1, 22);
  buf.writeUInt32LE(sr, 24); buf.writeUInt32LE(sr * 2, 28); buf.writeUInt16LE(2, 32); buf.writeUInt16LE(16, 34);
  buf.write("data", 36); buf.writeUInt32LE(samples.length * 2, 40);
  for (let i = 0; i < samples.length; i++) pcm[i] = Math.max(-32768, Math.min(32767, Math.round(samples[i] * 32767)));   // little-endian hosts only (x86/ARM)
  return buf;
}

/** A catalogue song rendered as audio at `bpm` (beats → seconds), after `leadBeats` of silence. */
export function renderSong(entry, { speed = 1, leadBeats = 0, delaySec = 0, mutate = null, ...opts } = {}) {
  const { notes } = parseMelody(entry.notation);
  const spb = 60 / (entry.bpm * speed);
  const played = mutate ? mutate(notes, entry) : notes;
  return renderNotes(played.map(n => ({ midi: n.midi, start: n.start * spb, dur: n.dur * spb })), { lead: leadBeats * spb + delaySec, ...opts });
}

/** One wrong note per bar: the second note of each bar is played a semitone too high. */
export function wrongNotePerBar(notes, entry) {
  const bpb = entry.beatsPerBar ?? 4, seen = new Set();
  return notes.map(n => {
    const bar = Math.floor(n.start / bpb + 1e-9);
    if (n.start - bar * bpb < 1 - 1e-9 || seen.has(bar)) return n;
    seen.add(bar);
    return { ...n, midi: n.midi + 1 };
  });
}

const here = dirname(fileURLToPath(import.meta.url));
export const FIXTURE_DIR = join(here, "..", "tests", "e2e", "fixtures");

/** Names (without extension) of every fixture generateAll() writes. */
export const FIXTURE_NAMES = ["a4", "open-strings", "scale-g", "ode-96", "ode-96-sharp", "ode-96-late", "ode-96-wrong", "silence"];

export function generateAll(dir = FIXTURE_DIR) {
  mkdirSync(dir, { recursive: true });
  const songs = JSON.parse(readFileSync(join(here, "..", "data", "songs.json"), "utf8"));
  const ode = songs.find(s => s.id === "ode-a-la-joie");
  const write = (name, samples) => writeFileSync(join(dir, name), toWav(samples));

  // steady A4 for the tuner
  write("a4.wav", renderNotes([{ midi: 69, start: 0, dur: 20 }], { lead: 0.5, gap: 0 }));
  // open strings, one after the other (tuner string detection)
  write("open-strings.wav", renderNotes([55, 62, 69, 76].map((m, i) => ({ midi: m, start: i * 2.5, dur: 2.4 })), { lead: 0.5 }));
  // G-major scale, one note per ~0.9 s (training screens, continuous mode)
  write("scale-g.wav", renderNotes([55, 57, 59, 60, 62, 64, 66, 67].map((m, i) => ({ midi: m, start: i * 0.9, dur: 0.85 })), { lead: 1 }));
  // "Ode à la joie" with a one-bar (4 beats) count-in of silence, played on time
  write("ode-96.wav", renderSong(ode, { leadBeats: 4 }));
  // same, but 40 cents sharp (should be judged out of tune)
  write("ode-96-sharp.wav", renderSong(ode, { leadBeats: 4, detuneCents: 40 }));
  // every note 180 ms late (tests that the latency compensation / timing verdict reacts)
  write("ode-96-late.wav", renderSong(ode, { leadBeats: 4, delaySec: 0.18 }));
  // one wrong note (a semitone too high) in every bar
  write("ode-96-wrong.wav", renderSong(ode, { leadBeats: 4, mutate: wrongNotePerBar }));
  // nothing at all
  write("silence.wav", new Float32Array(SAMPLE_RATE * 30));
  return FIXTURE_NAMES.map(n => n + ".wav");
}

if (process.argv[1] === fileURLToPath(import.meta.url)) console.log("wrote", generateAll().join(", "), "→", FIXTURE_DIR);
