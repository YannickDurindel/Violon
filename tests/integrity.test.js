import test from "node:test";
import assert from "node:assert/strict";
import { readFile, access } from "node:fs/promises";
import { VERSION } from "../js/version.js";

const root = p => new URL("../" + p, import.meta.url);
const read = p => readFile(root(p), "utf8");
const exists = p => access(root(p)).then(() => true, () => false);

test("service worker version matches the app version", async () => {
  const sw = await read("sw.js");
  assert.match(sw, new RegExp(`const VERSION = "${VERSION.replace(/\./g, "\\.")}"`));
});

test("every file precached by the service worker exists", async () => {
  const sw = await read("sw.js");
  const shell = sw.match(/const SHELL = \[([\s\S]*?)\];/)[1];
  const files = [...shell.matchAll(/"([^"]+)"/g)].map(m => m[1]).filter(f => f !== "./");
  assert.ok(files.length > 20);
  for (const f of files) assert.ok(await exists(f), `precached file missing: ${f}`);
});

test("every JS module is precached (so offline never breaks)", async () => {
  const sw = await read("sw.js");
  const { readdir } = await import("node:fs/promises");
  for (const dir of ["js", "js/core", "js/play", "js/features"]) {
    for (const f of await readdir(root(dir))) {
      if (!f.endsWith(".js")) continue;
      assert.ok(sw.includes(`"${dir}/${f}"`), `${dir}/${f} is not in the service worker shell list`);
    }
  }
});

test("every sheet-music file listed in the repertoire exists, with valid metadata", async () => {
  const pieces = JSON.parse(await read("data/pieces.json"));
  assert.ok(pieces.length > 100);
  const ids = new Set();
  for (const p of pieces) {
    assert.ok(!ids.has(p.id), `duplicate id ${p.id}`); ids.add(p.id);
    assert.ok(await exists("Partitions/" + p.file), `missing PDF: ${p.file}`);
    assert.ok(["public", "cc", "restricted"].includes(p.license), `${p.id}: license`);
    assert.ok(["Classique", "Pop & films", "Noël", "Folk"].includes(p.category), `${p.id}: category`);
  }
});

test("playable pieces in the repertoire point at real songs", async () => {
  const pieces = JSON.parse(await read("data/pieces.json"));
  const songs = JSON.parse(await read("data/songs.json"));
  const sid = new Set(songs.map(s => s.id));
  for (const p of pieces.filter(p => p.song)) assert.ok(sid.has(p.song), `${p.id} -> unknown song ${p.song}`);
  for (const s of songs.filter(s => s.midi)) assert.ok(await exists(s.midi), `missing midi ${s.midi}`);
});

test("manifest icons exist", async () => {
  const m = JSON.parse(await read("manifest.webmanifest"));
  for (const i of m.icons) assert.ok(await exists(i.src), i.src);
});
