// Shared helpers: out/<id>/ (Audiveris output) -> validated song object.
import { readFileSync, existsSync, readdirSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { convertFiles } from "./musicxml-to-song.mjs";
import { validateSong } from "./validate-songs.mjs";

/** piano-only / accompaniment-only pieces: nothing for a violin to play */
export const UNSUPPORTED = /^(?!.*violon-piano).*(-piano$|accompagnement)/;
const natural = (a, b) => a.localeCompare(b, "en", { numeric: true });

/**
 * Largest bar number printed at a system start, from the PDF text layer: the longest increasing run of
 * lone integers (italic bar numbers). Returns 0 when there is no usable text layer.
 */
export function pdfBarMax(pdf, pages) {
  let text = "";
  try { text = execFileSync("pdftotext", ["-raw", "-f", "1", "-l", String(pages), pdf, "-"], { encoding: "utf8", maxBuffer: 1 << 26 }); } catch { return 0; }
  const nums = text.split("\n").map(l => l.trim()).filter(l => /^\d{1,3}$/.test(l)).map(Number).filter(n => n >= 1 && n <= 400);
  // longest increasing subsequence with bounded steps (system starts are 2..40 bars apart)
  const best = [], prev = [];
  let top = -1;
  for (let i = 0; i < nums.length; i++) {
    best[i] = 1; prev[i] = -1;
    for (let j = 0; j < i; j++) if (nums[j] < nums[i] && nums[i] - nums[j] <= 40 && best[j] + 1 > best[i]) { best[i] = best[j] + 1; prev[i] = j; }
    if (top < 0 || best[i] > best[top] || (best[i] === best[top] && nums[i] > nums[top])) top = i;
  }
  const seq = [];
  for (let i = top; i >= 0; i = prev[i]) seq.unshift(nums[i]);
  return seq.length >= 3 ? seq[seq.length - 1] : 0;
}

/** Convert + validate the Audiveris output of one piece. Returns { song } or { fail, unsupported? }. */
export function songFromOut(piece, dir, pdf) {
  if (UNSUPPORTED.test(piece.id)) return { fail: "non pris en charge : piano seul / accompagnement (pas de partie de violon)", unsupported: true };
  if (!existsSync(join(dir, "DONE"))) return { fail: existsSync(join(dir, "FAILED")) ? "OMR : Audiveris n'a produit aucun MusicXML" : "OMR : pas encore traité" };
  const done = JSON.parse(readFileSync(join(dir, "DONE"), "utf8"));
  const files = readdirSync(dir).filter(f => /\.(mxl|xml)$/.test(f)).sort(natural).map(f => join(dir, f));
  let res;
  try { res = convertFiles(files, { title: piece.title }); } catch (e) { return { fail: "conversion : " + e.message }; }
  if (res.unsupported) return { fail: "non pris en charge : " + res.unsupported, unsupported: true };
  const pages = done.pages ?? 1, totalPages = done.totalPages ?? pages;
  const barMax = pdf ? pdfBarMax(pdf, pages) : 0;
  const song = {
    pieceId: piece.id, title: piece.title, composer: piece.composer ?? "", category: piece.category, bpm: res.bpm,
    beatsPerBar: res.beatsPerBar, totalBeats: res.totalBeats, source: `OMR de Partitions/${piece.file}`,
    confidence: "failed", checks: {}, warnings: res.warnings,
    meta: { ...res.meta, pages, totalPages, barMax, ocr: !done.noOcr }, notes: res.notes,
  };
  const v = validateSong(song, { pages, totalPages, barMax });
  song.confidence = v.confidence; song.checks = v.checks;
  return { song, failing: v.failing };
}

/** Is `b` a better transcription than `a`? (fewer failing checks, then more bars, then more notes) */
export function better(b, a) {
  if (!a?.song) return !!b?.song;
  if (!b?.song) return false;
  if (b.failing.length !== a.failing.length) return b.failing.length < a.failing.length;
  if (b.song.meta.rawBars !== a.song.meta.rawBars) return b.song.meta.rawBars > a.song.meta.rawBars;
  return b.song.notes.length > a.song.notes.length;
}
