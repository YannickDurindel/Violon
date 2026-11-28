#!/usr/bin/env node
// Compares the playable songs of data/songs.json (hand-typed / Mutopia MIDI) with the OMR result of the
// user's own PDF for the same piece. Prints pitch sequences bar by bar (first N bars).
//   node tools/omr/compare-existing.mjs [--bars 16] [--only canon-pachelbel]
import { readFileSync, existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { loadSong } from "../../js/play/library.js";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const args = process.argv.slice(2);
const bars = Number(args.includes("--bars") ? args[args.indexOf("--bars") + 1] : 16);
const only = args.includes("--only") ? args[args.indexOf("--only") + 1] : null;

// existing song id -> piece id of the user's PDF
export const PAIRS = {
  "canon-pachelbel": "canon-pachelbel",
  "ode-a-la-joie": "ode-to-joy-violon-2",
  "soldiers-joy": "soldier-s-joy-violon-traditionnel",
  "red-apple-rag": "red-apple-rag-violon-traditionnel",
  "martini-gavotte": "martini-gavotte",
  "ave-maria-gounod": "ave-maria",
};

const N = ["C", "C#", "D", "Eb", "E", "F", "F#", "G", "G#", "A", "Bb", "B"];
const name = m => N[m % 12] + (Math.floor(m / 12) - 1);
const fmt = d => String(+d.toFixed(2));

function perBar(notes, beatsPerBar, nBars) {
  const out = Array.from({ length: nBars }, () => []);
  for (const { midi, start, dur } of notes) {
    const b = Math.floor(start / beatsPerBar + 1e-6);
    if (b < nBars) out[b].push(`${name(midi)}:${fmt(dur)}`);
  }
  return out;
}

const fetchBytes = async p => new Uint8Array(readFileSync(join(ROOT, p)));
const catalog = JSON.parse(readFileSync(join(ROOT, "data/songs.json"), "utf8"));
for (const [oldId, pieceId] of Object.entries(PAIRS)) {
  if (only && only !== oldId && only !== pieceId) continue;
  const entry = catalog.find(e => e.id === oldId);
  const f = join(ROOT, "data/songs", `${pieceId}.json`);
  console.log(`\n=== ${oldId}  vs  ${pieceId} ===`);
  if (!entry) { console.log("(chanson existante introuvable)"); continue; }
  const old = await loadSong(entry, { fetchBytes });
  console.log(`existant : bpm ${old.bpm}, ${old.beatsPerBar} temps/mesure, ${old.notes.length} notes, source ${old.source}`);
  const a = perBar(old.notes, old.beatsPerBar, bars);
  if (!existsSync(f)) { console.log("OMR : pas de chanson (voir index.json)"); a.forEach((x, i) => console.log(String(i + 1).padStart(3), x.join(" ") || "(silence)")); continue; }
  const s = JSON.parse(readFileSync(f, "utf8"));
  console.log(`OMR      : bpm ${s.bpm}, ${s.beatsPerBar} temps/mesure, ${s.notes.length} notes, confiance ${s.confidence}`);
  const b = perBar(s.notes.map(([midi, start, dur]) => ({ midi, start, dur })), s.beatsPerBar, bars);
  for (let i = 0; i < bars; i++) {
    console.log(`bar ${i + 1}`);
    console.log("   MIDI/saisie :", a[i].join(" ") || "(silence)");
    console.log("   OMR du PDF  :", b[i].join(" ") || "(silence)");
  }
}
