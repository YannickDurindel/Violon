import test from "node:test";
import assert from "node:assert/strict";
import { access } from "node:fs/promises";
import { audit, loadPieces } from "../tools/audit-licenses.mjs";
import { CONFIG, isListable, needsAttribution } from "../js/config.js";

const exists = p => access(new URL("../" + p, import.meta.url)).then(() => true, () => false);

test("audit reports no problem on data/pieces.json", async () => {
  assert.deepEqual(audit(await loadPieces()), []);
});

test("audit detects a missing rights field", () => {
  const bad = [{ id: "x", title: "X", composer: "", source: "s", licenseNote: "n", license: "restricted" }];
  assert.ok(audit(bad).some(m => m.includes("rights")));
});

test("ids are unique and every PDF exists", async () => {
  const pieces = await loadPieces();
  assert.equal(new Set(pieces.map(p => p.id)).size, pieces.length);
  for (const p of pieces) assert.ok(await exists("Partitions/" + p.file), `missing ${p.file}`);
});

test("every public entry has a composer who died before 1900, or a credited public-domain source", async () => {
  for (const p of (await loadPieces()).filter(p => p.license === "public")) {
    assert.ok(p.composer, `${p.id}: no composer`);
    const early = typeof p.died === "number" && p.died < 1900;
    // Later composers (died 1900-1955, public domain in the EU since 70 years) need an explicit note.
    const credited = typeof p.died === "number" && p.died <= 1955 && /domaine public/i.test(p.licenseNote) && p.source;
    assert.ok(early || credited || p.composer === "Traditionnel", `${p.id}: public status not justified`);
  }
});

test("every cc entry carries attribution text (licence, editor and Mutopia source)", async () => {
  const cc = (await loadPieces()).filter(p => p.license === "cc");
  assert.ok(cc.length >= 3);
  for (const p of cc) {
    assert.equal(p.rights, "cc-by-sa");
    assert.match(p.licenseNote, /CC BY-SA/);
    assert.match(p.licenseNote, /©/);
    assert.match(p.source, /Mutopia/);
  }
});

test("restricted entries are never described as free", async () => {
  for (const p of (await loadPieces()).filter(p => p.license === "restricted"))
    assert.ok(["reserved", "unknown"].includes(p.rights), p.id);
});

test("commercial helpers follow the flag", async () => {
  const pieces = await loadPieces();
  const restricted = pieces.find(p => p.license === "restricted");
  const free = pieces.find(p => p.license === "public");
  assert.equal(typeof CONFIG.showRestrictedScores, "boolean");
  assert.equal(isListable(free), true);
  assert.equal(isListable(restricted), CONFIG.showRestrictedScores);
  assert.equal(needsAttribution(pieces.find(p => p.rights === "cc-by-sa")), true);
  assert.equal(needsAttribution(free), false);
});

test("legal pages exist and are precached", async () => {
  const { readFile } = await import("node:fs/promises");
  const sw = await readFile(new URL("../sw.js", import.meta.url), "utf8");
  for (const f of ["legal/confidentialite.html", "legal/conditions.html", "legal/credits.html"]) {
    assert.ok(await exists(f), f);
    assert.ok(sw.includes(`"${f}"`), `${f} not in sw.js SHELL`);
  }
});
