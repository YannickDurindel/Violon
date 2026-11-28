#!/usr/bin/env node
// Builds tools/omr/REPORT.md: generated numbers + table, followed by the hand-written findings
// kept in tools/omr/report-findings.md (Canon case, spot checks, weaknesses).
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, "../..");
const pieces = JSON.parse(readFileSync(join(ROOT, "data/pieces.json"), "utf8"));
const index = new Map(JSON.parse(readFileSync(join(ROOT, "data/songs/index.json"), "utf8")).map(e => [e.pieceId, e]));
const pages = id => {
  const p = pieces.find(x => x.id === id);
  try { return Number(/Pages:\s+(\d+)/.exec(execFileSync("pdfinfo", [join(ROOT, "Partitions", p.file)], { encoding: "utf8" }))[1]); } catch { return "?"; }
};

const rows = [];
const tally = { auto: 0, failed: 0, manual: 0, unsupported: 0, omrFail: 0, pending: 0 };
const reasons = {};
let totalPages = 0;
for (const p of pieces) {
  const e = index.get(p.id) || { confidence: "failed", file: null, warnings: ["absent de l'index"], notes: 0 };
  const pg = pages(p.id); if (typeof pg === "number") totalPages += pg;
  let omr = "oui", fails = "";
  if (e.unsupported) { omr = "non pris en charge"; tally.unsupported++; fails = e.warnings[0]; }
  else if (!e.file) {
    const pending = /pas encore/.test(e.warnings[0]);
    omr = pending ? "en attente" : "non"; tally[pending ? "pending" : "omrFail"]++; fails = e.warnings[0];
  } else {
    tally[e.confidence] = (tally[e.confidence] || 0) + 1;
    const song = JSON.parse(readFileSync(join(ROOT, "data/songs", e.file), "utf8"));
    const failing = Object.entries(song.checks || {}).filter(([, c]) => !c.pass).map(([k]) => k);
    failing.forEach(k => { reasons[k] = (reasons[k] || 0) + 1; });
    fails = failing.join(", ");
  }
  rows.push(`| ${p.id} | ${p.title.replace(/\|/g, "/")} | ${pg} | ${omr} | ${e.confidence}${e.unsupported ? " (n/a)" : ""} | ${e.notes || 0} | ${fails} |`);
}

const n = pieces.length;
const out = [];
out.push("# Rapport OMR — Partitions → morceaux jouables", "");
out.push("Généré par `node tools/omr/make-report.mjs` (Audiveris 5.11 + `musicxml-to-song.mjs` + `validate-songs.mjs`).", "");
out.push("## Chiffres globaux", "");
out.push(`- Pièces : **${n}** (${totalPages} pages de PDF)`);
out.push(`- \`confidence: auto\` (tous les contrôles passent) : **${tally.auto}**`);
out.push(`- \`confidence: manual\` (corrigées à la main) : **${tally.manual}**`);
out.push(`- \`confidence: failed\` (au moins un contrôle en échec, chanson écrite quand même pour réparation) : **${tally.failed}**`);
out.push(`- Non prises en charge (piano seul / accompagnement) : **${tally.unsupported}**`);
out.push(`- Audiveris sans sortie MusicXML : **${tally.omrFail}** ; pas encore traitées : **${tally.pending}**`);
out.push(`- Contrôles les plus souvent en échec : ${Object.entries(reasons).sort((a, b) => b[1] - a[1]).map(([k, v]) => `\`${k}\` ×${v}`).join(", ") || "—"}`, "");
out.push("## Table des 150 pièces", "");
out.push("| id | titre | pages | OMR | confiance | notes | contrôles en échec |", "|---|---|---|---|---|---|---|", ...rows, "");
const findings = join(HERE, "report-findings.md");
if (existsSync(findings)) out.push(readFileSync(findings, "utf8"));
writeFileSync(join(HERE, "REPORT.md"), out.join("\n") + "\n");
console.log(out.slice(3, 11).join("\n"));
