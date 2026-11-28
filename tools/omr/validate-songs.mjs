#!/usr/bin/env node
// Automatic plausibility checks for converted songs.
//   node tools/omr/validate-songs.mjs            validate data/songs/*.json, print a summary (read-only)
//   node tools/omr/validate-songs.mjs --write    also rewrite checks/confidence in each file and in index.json
//
// A song is `confidence: "auto"` only when EVERY check passes; otherwise "failed" + the failing checks.
// `confidence: "manual"` (set by a human/agent fixer after repairing a song) is never overwritten.

import { readFileSync, writeFileSync, readdirSync, existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, "../..");
const SONGS = join(ROOT, "data/songs");

const mod12 = x => ((x % 12) + 12) % 12;

/**
 * @param song  converter output (notes as [midi,start,dur], bpm, beatsPerBar, meta)
 * @param ctx   { pages, totalPages }  pages actually transcribed / pages in the PDF
 * @returns { confidence, failing:[names], checks:{name:{pass,detail}} }
 */
export function validateSong(song, ctx = {}) {
  const { notes, meta = {} } = song;
  const checks = {};
  const add = (name, pass, detail) => { checks[name] = { pass: !!pass, detail }; };

  add("notes", notes.length >= 8, `${notes.length} notes (min 8)`);
  add("wholeBars", meta.wholeBars, meta.wholeBars ? "se termine sur une mesure complète (anacrouse admise)" : "la dernière mesure est incomplète (ou lue de travers)");
  const ratio = meta.barsChecked ? meta.barsOk / meta.barsChecked : 0;
  add("barFill", ratio >= 0.9, `${meta.barsOk}/${meta.barsChecked} mesures complètes (${Math.round(ratio * 100)} %, min 90 %)`);
  const foldRatio = notes.length ? (meta.folded || 0) / notes.length : 1;
  add("range", foldRatio <= 0.03, `${meta.folded || 0} note(s) hors tessiture violon (G3–E7) sur ${notes.length}, brutes ${meta.rawMin}–${meta.rawMax}`);
  add("tempo", song.bpm >= 30 && song.bpm <= 220, `${song.bpm} bpm${meta.tempoDefaulted ? " (défaut)" : ""}`);

  // final note on tonic or dominant of the key signature (major or relative minor)
  const complete = !(ctx.totalPages && ctx.pages && ctx.pages < ctx.totalPages);
  add("complete", complete, complete ? "toutes les pages transcrites" : `partielle : ${ctx.pages} page(s) sur ${ctx.totalPages}`);
  if (notes.length) {
    const last = notes[notes.length - 1][0];
    const maj = mod12((meta.keyFifths || 0) * 7), min = mod12(maj + 9);
    const ok = [maj, mod12(maj + 7), min, mod12(min + 7)].includes(mod12(last));
    add("finalNote", ok || !complete, `dernière note pc ${mod12(last)}, tonique ${maj}/${min} (${meta.keyFifths || 0} altérations)${complete ? "" : " [ignoré : partielle]"}`);
  } else add("finalNote", false, "aucune note");

  let leaps = 0;
  for (let i = 1; i < notes.length; i++) if (Math.abs(notes[i][0] - notes[i - 1][0]) > 24) leaps++;
  const leapMax = Math.max(2, Math.floor(notes.length * 0.01));
  add("leaps", leaps <= leapMax, `${leaps} saut(s) > 2 octaves (max ${leapMax})`);

  const pages = ctx.pages || 1;
  const bpp = (meta.bars || 0) / pages;
  add("length", bpp >= 2 && bpp <= 70, `${meta.bars} mesures pour ${pages} page(s) (${bpp.toFixed(1)}/page, attendu 2–70)`);

  add("meter", (meta.timeSigCount || 1) <= 2, `${meta.timeSigCount || 1} métrique(s) différente(s) lue(s) (max 2 : au-delà, probablement des erreurs de lecture)`);
  add("parts", !meta.suspectParts, meta.suspectParts ? "plusieurs parties sans nom d'instrument (étiquettes de systèmes lues comme parties) : mesures probablement manquantes" : "partie violon identifiée");
  // bar numbers printed at the start of each system (text layer of the PDF): the OMR must have read at least that many bars
  if (ctx.barMax) add("barNumbers", (meta.rawBars ?? meta.bars) >= ctx.barMax, `${meta.rawBars ?? meta.bars} mesures lues, la page en annonce au moins ${ctx.barMax}`);

  const failing = Object.entries(checks).filter(([, c]) => !c.pass).map(([k]) => k);
  return { confidence: failing.length ? "failed" : "auto", failing, checks };
}

/** Compact JSON: header fields pretty-printed, notes 8 per line. */
export function stringifySong(song) {
  const { notes, ...rest } = song;
  const head = JSON.stringify(rest, null, 1).replace(/\n}$/, "");
  const rows = [];
  for (let i = 0; i < notes.length; i += 8) rows.push("  " + notes.slice(i, i + 8).map(n => `[${n.join(",")}]`).join(","));
  return `${head},\n "notes": [\n${rows.join(",\n")}\n ]\n}\n`;
}

export function indexEntry(song, file) {
  return {
    pieceId: song.pieceId, file, confidence: song.confidence, notes: song.notes.length,
    bars: song.meta?.bars ?? 0, bpm: song.bpm,
    warnings: [...(song.warnings || []), ...Object.entries(song.checks || {}).filter(([, c]) => !c.pass).map(([k, c]) => `échec ${k} : ${c.detail}`)],
  };
}

function main() {
  const write = process.argv.includes("--write");
  if (!existsSync(SONGS)) { console.error("data/songs/ absent"); process.exit(2); }
  const indexPath = join(SONGS, "index.json");
  const index = existsSync(indexPath) ? JSON.parse(readFileSync(indexPath, "utf8")) : [];
  const byId = new Map(index.map(e => [e.pieceId, e]));
  const tally = { auto: 0, failed: 0, manual: 0, unsupported: 0, missing: 0 };
  const reasons = {};
  for (const f of readdirSync(SONGS).filter(f => f.endsWith(".json") && f !== "index.json").sort()) {
    const song = JSON.parse(readFileSync(join(SONGS, f), "utf8"));
    if (song.confidence !== "manual") {
      const v = validateSong(song, { pages: song.meta?.pages, totalPages: song.meta?.totalPages, barMax: song.meta?.barMax });
      song.confidence = v.confidence; song.checks = v.checks;
    }
    tally[song.confidence] = (tally[song.confidence] || 0) + 1;
    for (const [k, c] of Object.entries(song.checks || {})) if (!c.pass) reasons[k] = (reasons[k] || 0) + 1;
    if (write) { writeFileSync(join(SONGS, f), stringifySong(song)); byId.set(song.pieceId, { ...byId.get(song.pieceId), ...indexEntry(song, f) }); }
  }
  for (const e of index) {
    if (!e.file) tally[e.unsupported ? "unsupported" : "missing"]++;
  }
  if (write) writeFileSync(indexPath, JSON.stringify([...byId.values()], null, 1) + "\n");
  console.log(`Chansons validées : auto=${tally.auto} manual=${tally.manual} failed=${tally.failed}`);
  console.log(`Sans fichier chanson (index) : non prises en charge=${tally.unsupported}, sans sortie OMR=${tally.missing}`);
  console.log("Contrôles en échec :", Object.entries(reasons).sort((a, b) => b[1] - a[1]).map(([k, n]) => `${k}=${n}`).join(", ") || "aucun");
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) main();
