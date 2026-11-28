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

const listOf = (src, name) => {
  const m = src.match(new RegExp(`const ${name} = \\[([\\s\\S]*?)\\];`));
  assert.ok(m, `${name} list not found in sw.js`);
  return [...m[1].matchAll(/"([^"]+)"/g)].map(x => x[1]);
};

async function walk(dir, ext) {
  const { readdir } = await import("node:fs/promises");
  const out = [];
  for (const d of await readdir(root(dir), { withFileTypes: true })) {
    const p = `${dir}/${d.name}`;
    if (d.isDirectory()) out.push(...await walk(p, ext));
    else if (ext.some(e => d.name.endsWith(e))) out.push(p);
  }
  return out;
}

test("every file required by the service worker exists, one entry per line", async () => {
  const sw = await read("sw.js");
  const shell = listOf(sw, "SHELL");
  assert.ok(shell.length > 20);
  assert.equal(new Set(shell).size, shell.length, "duplicate entries in SHELL");
  const block = sw.match(/const SHELL = \[([\s\S]*?)\];/)[1];
  for (const line of block.split("\n").filter(l => l.trim())) assert.equal((line.match(/"/g) || []).length, 2, `SHELL must hold one entry per line: ${line.trim()}`);
  for (const f of shell.filter(f => f !== "./")) assert.ok(await exists(f), `precached file missing: ${f}`);
});

test("everything the app needs offline is in the service worker SHELL list", async () => {
  const shell = new Set(listOf(await read("sw.js"), "SHELL"));
  const needed = [
    ...(await walk("js", [".js"])), ...(await walk("css", [".css"])),
    // data/songs/ (one file per OMR song) and data/strips/ (PDF line manifests) are loaded on demand and cached by the
    // runtime rules, so they are deliberately NOT precached (hundreds of small files would bloat the install).
    ...(await walk("data", [".json"])).filter(f => !f.startsWith("data/songs/") && !f.startsWith("data/strips/")),
    ...(await walk("Midi", [".mid"])),
    "index.html", "404.html", "accordeur.html", "gammes.html", "manifest.webmanifest",
    "icons/icon.svg", "icons/icon-180.png", "icons/icon-192.png", "icons/icon-512.png", "icons/icon-maskable-512.png",
  ];
  const missing = needed.filter(f => !shell.has(f));
  assert.deepEqual(missing, [], `add these lines to SHELL in sw.js:\n  "${missing.join('",\n  "')}",`);
});

test("index.html: CSP + referrer policy, no inline script, boot guard, icons", async () => {
  const html = await read("index.html");
  const csp = html.match(/http-equiv="Content-Security-Policy" content="([^"]+)"/)?.[1];
  assert.ok(csp, "missing CSP meta");
  assert.match(csp, /script-src 'self'(;|$)/);
  assert.doesNotMatch(csp, /script-src[^;]*unsafe-inline/);
  assert.match(csp, /object-src 'none'/);
  assert.match(html, /<meta name="referrer"/);
  assert.doesNotMatch(html, /<script(?![^>]*\bsrc=)[^>]*>/, "inline <script> would be blocked by the CSP");
  assert.match(html, /js\/boot\.js/);
  assert.match(html, /apple-touch-icon" href="icons\/icon-180\.png"/);
});

test("innerHTML is never used by the shell", async () => {
  assert.doesNotMatch(await read("js/app.js"), /innerHTML|outerHTML|insertAdjacentHTML/);
  assert.doesNotMatch(await read("js/boot.js"), /innerHTML|outerHTML|insertAdjacentHTML/);
});

test("legacy pages redirect to the right route", async () => {
  assert.match(await read("accordeur.html"), /index\.html#accordeur/);
  assert.match(await read("gammes.html"), /index\.html#entrainement\/gammes/);
  assert.match(await read("404.html"), /Page introuvable/);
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

test("manifest: id, shortcuts, screenshots and real icon sizes", async () => {
  const m = JSON.parse(await read("manifest.webmanifest"));
  assert.ok(m.id);
  assert.ok(m.icons.some(i => i.purpose === "maskable"), "needs a maskable icon");
  for (const i of [...m.icons, ...m.screenshots, ...m.shortcuts.flatMap(s => s.icons)]) {
    assert.ok(await exists(i.src), i.src);
    if (i.type === "image/png") {
      const buf = await readFile(root(i.src));
      const [w, hgt] = [buf.readUInt32BE(16), buf.readUInt32BE(20)];
      assert.equal(`${w}x${hgt}`, i.sizes, `${i.src} declared ${i.sizes} but is ${w}x${hgt}`);
    }
  }
  const targets = new Set(["accordeur", "jouer"]);
  for (const s of m.shortcuts) targets.delete(s.url.split("#")[1]);
  assert.equal(targets.size, 0, "shortcuts for Accordeur and Jouer");
  assert.ok(m.screenshots.some(s => s.form_factor === "wide") && m.screenshots.some(s => s.form_factor === "narrow"));
});
