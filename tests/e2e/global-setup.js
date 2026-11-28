// Generates the fake-microphone WAV fixtures once, before the browser tests run.
import { existsSync } from "node:fs";
import { join } from "node:path";
import { generateAll, FIXTURE_DIR } from "../../tools/make-violin-wav.mjs";

export default function globalSetup() {
  if (!existsSync(join(FIXTURE_DIR, "ode-96.wav"))) generateAll();
}
