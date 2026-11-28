#!/usr/bin/env node
// out/<pieceId>/*.mxl -> data/songs/<pieceId>.json + data/songs/index.json (all pieces).
//   node tools/omr/build-songs.mjs [--only id1,id2]
// Re-running overwrites songs except those marked confidence "manual" (hand-fixed).
import { readFileSync, writeFileSync, mkdirSync, existsSync, readdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { convertFiles } from "./musicxml-to-song.mjs";
import { validateSong, stringifySong, indexEntry } from "./validate-songs.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, "../..");
const OUT = join(HERE, "out");
const DEST = join(ROOT, "data/songs");
const args = process.argv.slice(2);
const only = (args.includes("--only") ? args[args.indexOf("--only") + 1] : "").split(",").filter(Boolean);
const pieces = JSON.parse(readFileSync(join(ROOT, "data/pieces.json"), "utf8"));
mkdirSync(DEST, { recursive: true });

// piano-only / accompaniment-only pieces: nothing for a violin to play
const UNSUPPORTED = /^(?!.*violon-piano).*(-piano$|accompagnement)/;
const natural = (a, b) => a.localeCompare(b, "en", { numeric: true });

const indexPath = join(DEST, "index.json");
const old = existsSync(indexPath) ? new Map(JSON.parse(readFileSync(indexPath, "utf8")).map(e => [e.pieceId, e])) : new Map();
const index = [];
for (const p of pieces) {
  if (only.length && !only.includes(p.id)) { if (old.has(p.id)) index.push(old.get(p.id)); continue; }
  const file = `${p.id}.json`;
  const target = join(DEST, file);
  if (existsSync(target) && JSON.parse(readFileSync(target, "utf8")).confidence === "manual") { index.push(old.get(p.id)); continue; }
  const fail = (reason, extra = {}) => index.push({ pieceId: p.id, file: null, confidence: "failed", notes: 0, bars: 0, bpm: 0, warnings: [reason], ...extra });
  if (UNSUPPORTED.test(p.id)) { fail("non pris en charge : piano seul / accompagnement (pas de partie de violon)", { unsupported: true }); continue; }
  const dir = join(OUT, p.id);
  if (!existsSync(join(dir, "DONE"))) { fail(existsSync(join(dir, "FAILED")) ? "OMR : Audiveris n'a produit aucun MusicXML" : "OMR : pas encore traité"); continue; }
  const done = JSON.parse(readFileSync(join(dir, "DONE"), "utf8"));
  const files = readdirSync(dir).filter(f => /\.(mxl|xml)$/.test(f)).sort(natural).map(f => join(dir, f));
  let res;
  try { res = convertFiles(files, { title: p.title }); } catch (e) { fail("conversion : " + e.message); continue; }
  if (res.unsupported) { fail("non pris en charge : " + res.unsupported, { unsupported: true }); continue; }
  const pages = done.pages ?? 1, totalPages = done.totalPages ?? pages;
  const song = {
    pieceId: p.id, title: p.title, composer: p.composer ?? "", category: p.category, bpm: res.bpm,
    beatsPerBar: res.beatsPerBar, totalBeats: res.totalBeats, source: `OMR de Partitions/${p.file}`,
    confidence: "failed", checks: {}, warnings: res.warnings,
    meta: { ...res.meta, pages, totalPages }, notes: res.notes,
  };
  const v = validateSong(song, { pages, totalPages });
  song.confidence = v.confidence; song.checks = v.checks;
  writeFileSync(target, stringifySong(song));
  index.push(indexEntry(song, file));
}
writeFileSync(indexPath, JSON.stringify(index, null, 1) + "\n");
const c = { auto: 0, failed: 0 };
for (const e of index) c[e.confidence] = (c[e.confidence] || 0) + 1;
console.log(`index : ${index.length} pièces, auto=${c.auto} failed=${c.failed}`);
