// Generates the fake-microphone WAV fixtures before the browser tests run.
// Generation is deterministic (seeded noise) and takes a couple of seconds; it is skipped
// when every fixture exists and was produced by the current version of the generator
// (a content hash of the generator and its inputs is stored next to them).
import { existsSync, readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { createHash } from "node:crypto";
import { generateAll, FIXTURE_DIR, FIXTURE_NAMES } from "../../tools/make-violin-wav.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const STAMP = join(FIXTURE_DIR, ".stamp");

function inputsHash() {
  const h = createHash("sha1");
  for (const f of ["tools/make-violin-wav.mjs", "data/songs.json", "js/play/song.js", "js/core/music.js"]) h.update(readFileSync(join(root, f)));
  return h.digest("hex");
}

export default function globalSetup() {
  const hash = inputsHash();
  const complete = FIXTURE_NAMES.every(n => existsSync(join(FIXTURE_DIR, n + ".wav")));
  const fresh = existsSync(STAMP) && readFileSync(STAMP, "utf8") === hash;
  if (complete && fresh) return;
  generateAll();
  mkdirSync(FIXTURE_DIR, { recursive: true });
  writeFileSync(STAMP, hash);
}
