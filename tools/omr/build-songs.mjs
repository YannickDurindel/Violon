#!/usr/bin/env node
// out/<pieceId>/*.mxl -> data/songs/<pieceId>.json + data/songs/index.json (all pieces).
//   node tools/omr/build-songs.mjs [--only id1,id2]
// Re-running overwrites songs except those marked confidence "manual" (hand-fixed).
import { readFileSync, writeFileSync, mkdirSync, existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { stringifySong, indexEntry } from "./validate-songs.mjs";
import { songFromOut } from "./pipeline.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, "../..");
const OUT = join(HERE, "out");
const DEST = join(ROOT, "data/songs");
const args = process.argv.slice(2);
const only = (args.includes("--only") ? args[args.indexOf("--only") + 1] : "").split(",").filter(Boolean);
const pieces = JSON.parse(readFileSync(join(ROOT, "data/pieces.json"), "utf8"));
mkdirSync(DEST, { recursive: true });

const indexPath = join(DEST, "index.json");
const old = existsSync(indexPath) ? new Map(JSON.parse(readFileSync(indexPath, "utf8")).map(e => [e.pieceId, e])) : new Map();
const index = [];
for (const p of pieces) {
  if (only.length && !only.includes(p.id)) { if (old.has(p.id)) index.push(old.get(p.id)); continue; }
  const file = `${p.id}.json`;
  const target = join(DEST, file);
  if (existsSync(target) && JSON.parse(readFileSync(target, "utf8")).confidence === "manual") { index.push(old.get(p.id)); continue; }
  const r = songFromOut(p, join(OUT, p.id), join(ROOT, "Partitions", p.file));
  if (!r.song) {
    index.push({ pieceId: p.id, file: null, confidence: "failed", notes: 0, bars: 0, bpm: 0, warnings: [r.fail], ...(r.unsupported ? { unsupported: true } : {}) });
    continue;
  }
  writeFileSync(target, stringifySong(r.song));
  index.push(indexEntry(r.song, file));
}
writeFileSync(indexPath, JSON.stringify(index, null, 1) + "\n");
const c = { auto: 0, failed: 0 };
for (const e of index) c[e.confidence] = (c[e.confidence] || 0) + 1;
console.log(`index : ${index.length} pièces, auto=${c.auto} failed=${c.failed}`);
