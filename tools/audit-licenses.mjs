#!/usr/bin/env node
// Prints the licence classification of data/pieces.json and exits non-zero when an entry
// lacks its `rights` / `source` metadata (or is inconsistent). Usage: node tools/audit-licenses.mjs [--quiet]
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";

export const RIGHTS = ["pd", "cc-by-sa", "reserved", "unknown"];
export const LICENSE_OF = { pd: "public", "cc-by-sa": "cc", reserved: "restricted", unknown: "restricted" };

export async function loadPieces() {
  return JSON.parse(await readFile(new URL("../data/pieces.json", import.meta.url), "utf8"));
}

/** Returns a list of human-readable problems (empty when the data is complete and consistent). */
export function audit(pieces) {
  const problems = [];
  const ids = new Set();
  for (const p of pieces) {
    const at = `${p.id ?? "?"}`;
    if (ids.has(p.id)) problems.push(`${at}: identifiant en double`);
    ids.add(p.id);
    if (!RIGHTS.includes(p.rights)) problems.push(`${at}: champ rights manquant ou invalide (${p.rights})`);
    if (!p.source) problems.push(`${at}: champ source manquant`);
    if (typeof p.composer !== "string") problems.push(`${at}: champ composer manquant`);
    if (!p.licenseNote) problems.push(`${at}: champ licenseNote manquant`);
    if (RIGHTS.includes(p.rights) && LICENSE_OF[p.rights] !== p.license)
      problems.push(`${at}: license "${p.license}" incohérent avec rights "${p.rights}"`);
  }
  return problems;
}

export function table(pieces) {
  const rows = pieces.map(p => [p.rights ?? "—", p.license ?? "—", p.id, (p.composer || "—").slice(0, 28), (p.source || "—").slice(0, 40)]);
  rows.sort((a, b) => a[0].localeCompare(b[0]) || a[2].localeCompare(b[2]));
  const w = [9, 10, 52, 28, 40];
  const line = r => r.map((c, i) => String(c).padEnd(w[i])).join(" ");
  return [line(["rights", "license", "id", "composer", "source"]), ...rows.map(line)].join("\n");
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const pieces = await loadPieces();
  const problems = audit(pieces);
  if (!process.argv.includes("--quiet")) {
    console.log(table(pieces));
    const counts = {};
    for (const p of pieces) counts[p.rights] = (counts[p.rights] ?? 0) + 1;
    console.log("\n" + pieces.length + " partitions — " + Object.entries(counts).map(([k, v]) => `${k}: ${v}`).join(", "));
  }
  if (problems.length) { console.error("\nProblèmes :\n- " + problems.join("\n- ")); process.exit(1); }
}
