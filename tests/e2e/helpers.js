import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const fixtures = join(dirname(fileURLToPath(import.meta.url)), "fixtures");

/**
 * Chromium launch options that replace the microphone by a WAV file.
 * Usage at the top of a spec:   test.use(fakeMic("ode-96"));
 * The file starts playing when the page opens the microphone (and loops unless noloop).
 */
export function fakeMic(name, { loop = true } = {}) {
  return {
    launchOptions: {
      args: [
        "--use-fake-device-for-media-stream",
        "--use-fake-ui-for-media-stream",
        `--use-file-for-fake-audio-capture=${join(fixtures, name + ".wav")}${loop ? "" : "%noloop"}`,
        "--autoplay-policy=no-user-gesture-required",
      ],
    },
  };
}

/** Collects console errors and uncaught exceptions so a test can assert there were none. */
export function trackErrors(page) {
  const errors = [];
  page.on("pageerror", e => errors.push("pageerror: " + e.message));
  page.on("console", m => { if (m.type() === "error") errors.push("console: " + m.text()); });
  return errors;
}

export const goto = (page, hash = "") => page.goto("index.html" + (hash ? "#" + hash : ""));
