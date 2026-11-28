// Every repertoire piece has a strips manifest; every "ok" piece has real, consistent images.
import test from "node:test";
import assert from "node:assert/strict";
import { readFile, access, stat } from "node:fs/promises";
import { validateManifest, buildLayout } from "../js/play/stripplayer.js";

const root = p => new URL("../" + p, import.meta.url);
const json = async p => JSON.parse(await readFile(root(p), "utf8"));
const exists = p => access(root(p)).then(() => true, () => false);

test("all pieces appear in data/strips/index.json with a known status", async () => {
  const pieces = await json("data/pieces.json");
  const index = await json("data/strips/index.json");
  const byId = new Map(index.map(e => [e.id, e]));
  assert.equal(index.length, pieces.length);
  for (const p of pieces) {
    const e = byId.get(p.id);
    assert.ok(e, `${p.id} missing from the strips index`);
    assert.ok(["ok", "needs-review", "unsupported"].includes(e.status), `${p.id}: status ${e.status}`);
    assert.ok(await exists(`data/strips/${p.id}.json`), `${p.id}: manifest missing`);
  }
});

test("playable manifests: valid, images exist and stay small, bars inside the strip", async () => {
  const index = await json("data/strips/index.json");
  let ok = 0;
  for (const e of index) {
    const m = await json(`data/strips/${e.id}.json`);
    assert.equal(m.pieceId, e.id);
    assert.equal(m.status, e.status);
    assert.equal(m.systems.length, e.strips, `${e.id}: strip count differs from the index`);
    if (m.status === "unsupported") { assert.equal(m.systems.length, 0); assert.ok(m.warnings.length, `${e.id}: reason missing`); continue; }
    const v = validateManifest(m);
    assert.ok(v.ok, `${e.id}: ${v.errors.join(", ")}`);
    if (m.status === "ok") ok++;
    for (const s of m.systems) {
      assert.ok(s.img.startsWith(`strips/${e.id}/`));
      assert.ok(await exists(s.img), `${e.id}: ${s.img} missing`);
      assert.ok((await stat(root(s.img))).size < 90_000, `${s.img} too big`);
      assert.ok(s.staffTop + s.staffHeight <= s.height + 1, `${s.img}: staff outside image`);
      for (const b of s.bars) assert.ok(b > 0 && b <= s.width, `${s.img}: bar ${b} outside`);
    }
    const L = buildLayout(m.systems);
    assert.ok(L.barCount >= 1 && L.barWidth > 20, `${e.id}: no usable bar width`);
  }
  assert.ok(ok > 100, `only ${ok} ok pieces`);
});
