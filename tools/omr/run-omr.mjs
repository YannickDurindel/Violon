#!/usr/bin/env node
// Feeds every PDF listed in data/pieces.json to Audiveris (headless batch).
// Resumable: a piece with out/<id>/DONE (or FAILED) is skipped unless --force.
//   node tools/omr/run-omr.mjs [--no-ocr] [--jobs 2] [--only id1,id2] [--force] [--timeout-per-page 150]
import { spawn, execFileSync } from "node:child_process";
import { readFileSync, writeFileSync, mkdirSync, existsSync, readdirSync, rmSync, renameSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import os from "node:os";
import { songFromOut, better } from "./pipeline.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, "../..");
const BIN = join(HERE, "vendor/root/opt/audiveris/bin/Audiveris");
const OUT = join(HERE, "out");
const args = process.argv.slice(2);
const opt = (k, d) => { const i = args.indexOf("--" + k); return i < 0 ? d : args[i + 1]; };
const jobs = Number(opt("jobs", Math.max(1, Math.floor(os.cpus().length / 2))));
const only = (opt("only", "") || "").split(",").filter(Boolean);
const force = args.includes("--force");
const maxPages = Number(opt("max-pages", 10)); // longer PDFs: only the first pages are transcribed (flagged partial)
const CAPS = { "kreutzer-42-etudes-violon-seul": 4 };
const retry = args.includes("--retry"); // second pass: re-run every non-auto piece without OCR, keep the better result
const noOcr = args.includes("--no-ocr") || retry; // some scores (system labels like "-2-") get split into bogus parts by the OCR: rerun without it
const perPage = Number(opt("timeout-per-page", 150)) * 1000;

if (!existsSync(BIN)) { console.error("Audiveris absent: lancez tools/omr/setup.sh"); process.exit(2); }
const pieces = JSON.parse(readFileSync(join(ROOT, "data/pieces.json"), "utf8"));

function pageCount(pdf) {
  try { return Number(/Pages:\s+(\d+)/.exec(execFileSync("pdfinfo", [pdf], { encoding: "utf8" }))[1]); } catch { return 1; }
}

// --suspects: pieces whose converted song flagged bogus parts (see README) -> use with --no-ocr --force
let suspects = null;
if (args.includes("--suspects")) {
  suspects = [];
  const dir = join(ROOT, "data/songs");
  for (const f of existsSync(dir) ? readdirSync(dir) : []) {
    if (!f.endsWith(".json") || f === "index.json") continue;
    const s = JSON.parse(readFileSync(join(dir, f), "utf8"));
    if (s.meta?.suspectParts) suspects.push(s.pieceId);
  }
  console.log("suspects :", suspects.join(", "));
}
function needsRetry(p) {
  const dir = join(OUT, p.id);
  if (!existsSync(join(dir, "DONE")) || existsSync(join(dir, "RETRIED")) || JSON.parse(readFileSync(join(dir, "DONE"), "utf8")).noOcr) return false;
  const r = songFromOut(p, dir, join(ROOT, "Partitions", p.file));
  return !!r.song && r.song.confidence !== "auto";
}
const todo = pieces
  .filter(p => !only.length || only.includes(p.id))
  .filter(p => !suspects || suspects.includes(p.id))
  .map(p => {
    const pdf = join(ROOT, "Partitions", p.file), total = pageCount(pdf);
    const cap = Math.min(maxPages, CAPS[p.id] ?? maxPages);
    return { ...p, pdf, totalPages: total, pages: Math.min(total, cap) };
  })
  .filter(p => retry ? needsRetry(p) : force || !(existsSync(join(OUT, p.id, "DONE")) || existsSync(join(OUT, p.id, "FAILED"))))
  .sort((a, b) => a.pages - b.pages);

console.log(`${todo.length} pièce(s) à traiter, ${jobs} job(s) en parallèle`);

function runOne(p, dir = join(OUT, p.id)) {
  return new Promise(res => {
    rmSync(dir, { recursive: true, force: true });
    mkdirSync(dir, { recursive: true });
    const t0 = Date.now();
    const env = { ...process.env, TESSDATA_PREFIX: join(HERE, noOcr ? "vendor/tessdata-none" : "vendor/tessdata"), JAVA_TOOL_OPTIONS: "-Xmx3g" };
    const child = spawn(BIN, ["-batch", "-transcribe", "-export", ...(p.pages < p.totalPages ? ["-sheets", `1-${p.pages}`] : []), "-output", dir, "--", p.pdf], { env, stdio: ["ignore", "pipe", "pipe"] });
    const log = [];
    child.stdout.on("data", d => log.push(d));
    child.stderr.on("data", d => log.push(d));
    const timeout = Math.max(300000, perPage * p.pages);
    const timer = setTimeout(() => { child.kill("SIGKILL"); log.push(Buffer.from("\nTIMEOUT\n")); }, timeout);
    child.on("close", code => {
      clearTimeout(timer);
      writeFileSync(join(dir, "audiveris.log"), Buffer.concat(log));
      const mxl = readdirSync(dir).filter(f => /\.(mxl|xml)$/.test(f));
      const secs = Math.round((Date.now() - t0) / 1000);
      writeFileSync(join(dir, mxl.length ? "DONE" : "FAILED"), JSON.stringify({ code, secs, files: mxl, pages: p.pages, totalPages: p.totalPages, noOcr }));
      console.log(`${mxl.length ? "ok  " : "FAIL"} ${p.id} (${p.pages}p, ${secs}s, ${mxl.length} fichier(s))`);
      res();
    });
  });
}

async function retryOne(p) {
  const dir = join(OUT, p.id), alt = join(OUT, p.id + ".noocr");
  const pdf = join(ROOT, "Partitions", p.file);
  const before = songFromOut(p, dir, pdf);
  await runOne(p, alt);
  const after = songFromOut(p, alt, pdf);
  const keep = better(after, before);
  if (keep) { rmSync(join(OUT, p.id + ".ocr"), { recursive: true, force: true }); renameSync(dir, join(OUT, p.id + ".ocr")); renameSync(alt, dir); }
  else rmSync(alt, { recursive: true, force: true });
  writeFileSync(join(dir, "RETRIED"), JSON.stringify({ keptNoOcr: keep, before: before.failing, after: after.failing }));
  console.log(`  retry ${p.id}: ${keep ? "sans OCR retenu" : "OCR conservé"} (${before.failing?.join(",") || "-"} -> ${after.failing?.join(",") || "-"})`);
}

let next = 0;
await Promise.all(Array.from({ length: jobs }, async () => { while (next < todo.length) { const p = todo[next++]; await (retry ? retryOne(p) : runOne(p)); } }));
console.log("terminé");
