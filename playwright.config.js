// End-to-end tests: real Chromium, real page, with a fake microphone fed from WAV files.
// Each git worktree picks its own port (derived from its path) so parallel runs never collide.
import { defineConfig, devices } from "@playwright/test";
import { createHash } from "node:crypto";

const port = 4100 + (parseInt(createHash("md5").update(process.cwd()).digest("hex").slice(0, 6), 16) % 800);

export default defineConfig({
  testDir: "tests/e2e",
  globalSetup: "./tests/e2e/global-setup.js",
  timeout: 60_000,
  expect: { timeout: 10_000 },
  fullyParallel: true,
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? [["github"], ["html", { open: "never" }]] : "list",
  use: {
    baseURL: `http://127.0.0.1:${port}/`,
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
    permissions: ["microphone"],
  },
  projects: [
    // desktop runs everything except the phone-only variants; mobile runs only @mobile tests
    { name: "desktop", use: { ...devices["Desktop Chrome"], viewport: { width: 1280, height: 800 } }, grepInvert: /@mobile/ },
    { name: "mobile", use: { ...devices["Pixel 7"] }, grep: /@mobile/ },
  ],
  webServer: {
    command: `exec python3 -m http.server ${port} --bind 127.0.0.1`,
    url: `http://127.0.0.1:${port}/index.html`,
    reuseExistingServer: !process.env.CI,
    stdout: "ignore",
    stderr: "ignore",
  },
});
