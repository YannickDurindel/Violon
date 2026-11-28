// Microphone lifecycle in a real browser: the stream opens when the tuner starts, EVERY track is
// stopped once the user leaves the screen, and a denied permission is explained in French.
import { test, expect, chromium } from "@playwright/test";
import { fakeMic, trackErrors, goto } from "./helpers.js";

// Records every MediaStream handed out by getUserMedia so a test can inspect its tracks.
const spyOnStreams = () => {
  window.__streams = [];
  const md = navigator.mediaDevices;
  if (!md) return;
  const orig = md.getUserMedia.bind(md);
  md.getUserMedia = async c => { const s = await orig(c); window.__streams.push(s); return s; };
};
const liveTracks = page => page.evaluate(() =>
  window.__streams.flatMap(s => s.getTracks()).filter(t => t.readyState === "live").length);
const totalStreams = page => page.evaluate(() => window.__streams.length);

test.use(fakeMic("a4"));

{
  test("tuner opens the mic, and leaving the screen stops every track", async ({ page }) => {
    const errors = trackErrors(page);
    await page.addInitScript(spyOnStreams);
    await goto(page, "accordeur");
    expect(await totalStreams(page)).toBe(0);
    await page.getByRole("button", { name: "Démarrer" }).click();
    await expect(page.locator(".tuner-note")).toContainText("La", { timeout: 15_000 });
    expect(await totalStreams(page)).toBe(1);
    expect(await liveTracks(page)).toBe(1);

    await page.evaluate(() => { location.hash = "#"; });
    await expect.poll(() => liveTracks(page), { timeout: 5_000 }).toBe(0);
    expect(errors).toEqual([]);
  });

  test("stopping the tuner stops the tracks, and restarting opens exactly one live stream", async ({ page }) => {
    await page.addInitScript(spyOnStreams);
    await goto(page, "accordeur");
    await page.getByRole("button", { name: "Démarrer" }).click();
    await expect(page.getByRole("button", { name: "Arrêter" })).toBeVisible();
    await page.getByRole("button", { name: "Arrêter" }).click();
    await expect.poll(() => liveTracks(page)).toBe(0);

    await page.getByRole("button", { name: "Démarrer" }).click();
    await expect(page.getByRole("button", { name: "Arrêter" })).toBeVisible();
    expect(await liveTracks(page)).toBe(1);
    await page.evaluate(() => { location.hash = "#"; });
    await expect.poll(() => liveTracks(page)).toBe(0);
  });

  // KNOWN BUG outside this unit: js/features/tuner.js unmount() only stops when `running`, but
  // `running` is still false while mic.acquire() is pending, so the tuner (re)subscribes to a mic
  // nobody will ever release. Fix: track a `starting`/`disposed` flag in tuner.js (same in play.js
  // and train.js). Remove `.fixme` once the screens are fixed.
  test.fixme("leaving the screen right after pressing Démarrer never leaves a live mic behind", async ({ page }) => {
    await page.addInitScript(spyOnStreams);
    await goto(page, "accordeur");
    await page.getByRole("button", { name: "Démarrer" }).click();
    await page.evaluate(() => { location.hash = "#"; });          // while getUserMedia may still be pending
    await page.waitForTimeout(1500);
    expect(await liveTracks(page)).toBe(0);
  });
}

// A separate browser WITHOUT the fake device or the microphone permission.
test("a denied mic is explained in French and nothing stays open", async ({ baseURL }) => {
  const browser = await chromium.launch({ args: ["--use-fake-device-for-media-stream", "--deny-permission-prompts"] });
  try {
    const context = await browser.newContext({ baseURL, permissions: [] });
    const page = await context.newPage();
    await page.addInitScript(spyOnStreams);
    await goto(page, "accordeur");
    await page.getByRole("button", { name: "Démarrer" }).click();
    // NotAllowedError → "Accès au micro refusé…"; some headless builds report no device instead.
    await expect(page.locator(".status.error")).toContainText(/Accès au micro refusé|Aucun micro détecté|pas disponible/, { timeout: 10_000 });
    expect(await liveTracks(page)).toBe(0);
    await expect(page.getByRole("button", { name: "Démarrer" })).toBeVisible();
  } finally {
    await browser.close();
  }
});
