// Tuner QA with the real pipeline: fake microphone (WAV) -> YIN -> display.
import { test, expect, chromium } from "@playwright/test";
import { fakeMic, trackErrors, goto } from "./helpers.js";

test.use(fakeMic("a4"));

const micState = page => page.evaluate(() => ({ status: window.__violon.ctx.mic.status, owners: window.__violon.ctx.mic.owners.size }));
const start = page => page.getByRole("button", { name: "Démarrer" }).click();

/** Replaces getUserMedia: rejects with `name`, or (delayMs) delays the real call. */
const stubMedia = (page, { reject, delayMs = 0 } = {}) => page.addInitScript(({ reject, delayMs }) => {
  const md = navigator.mediaDevices; const orig = md.getUserMedia.bind(md);
  md.getUserMedia = async c => {
    if (delayMs) await new Promise(r => setTimeout(r, delayMs));
    if (reject) { const e = new Error("stub"); e.name = reject; throw e; }
    return orig(c);
  };
}, { reject, delayMs });

test.describe("accordeur — open strings", () => {
  test("lights Sol, Ré, La, Mi in turn", async ({ baseURL }) => {
    // a second browser, because a describe group cannot swap the fake microphone file
    const browser = await chromium.launch(fakeMic("open-strings").launchOptions);
    const ctx = await browser.newContext({ baseURL, permissions: ["microphone"] });
    const page = await ctx.newPage();
    const errors = trackErrors(page);
    await goto(page, "accordeur");
    await start(page);
    for (const [midi, name] of [[55, "Sol"], [62, "Ré"], [69, "La"], [76, "Mi"]]) {
      await expect(page.locator(`.peg[data-midi="${midi}"]`)).toHaveClass(/active/, { timeout: 15_000 });
      await expect(page.locator(".tuner-note")).toContainText(name);
    }
    expect(errors).toEqual([]);
    await browser.close();
  });
});

test.describe("accordeur — A4", () => {
  test("reads La, in tune, ~440 Hz; stop releases the mic", async ({ page }) => {
    await goto(page, "accordeur");
    await start(page);
    await expect(page.locator(".tuner-note")).toContainText("La", { timeout: 15_000 });
    await expect(page.locator(".tuner-note")).toHaveClass(/in-tune/);
    await expect(page.locator(".tuner-freq")).toContainText(/44\d\.\d Hz/);
    await expect(page.locator(".status", { hasText: "Corde de La : juste" })).toBeVisible();
    expect((await micState(page)).status).toBe("live");
    await page.getByRole("button", { name: "Arrêter" }).click();
    await expect.poll(() => micState(page)).toEqual({ status: "idle", owners: 0 });
    await expect(page.locator(".tuner-note")).toHaveText("–");
  });

  test("hints are correct both ways and follow the A4 setting", async ({ page }) => {
    await goto(page, "accordeur");
    await page.evaluate(() => window.__violon.ctx.store.updateSettings({ a4: 466 }));
    await expect(page.locator('.peg[data-midi="69"] .hz')).toHaveText("466 Hz");
    await start(page);
    // 440 Hz played against a 466 Hz reference -> the string is too low
    await expect(page.locator(".status", { hasText: "Corde de La : trop bas — montez" })).toBeVisible({ timeout: 15_000 });
    await page.evaluate(() => window.__violon.ctx.store.updateSettings({ a4: 415 }));
    await expect(page.locator('.peg[data-midi="69"] .hz')).toHaveText("415 Hz");
    await expect(page.locator(".status", { hasText: "Corde de La : trop haut — descendez" })).toBeVisible({ timeout: 15_000 });
  });

  test("tapping a string plays the reference and pauses the display", async ({ page }) => {
    await goto(page, "accordeur");
    await start(page);
    await expect(page.locator(".tuner-note")).toContainText("La", { timeout: 15_000 });
    await page.locator('.peg[data-midi="55"]').click();
    await expect(page.locator('.peg[data-midi="55"]')).toHaveClass(/playing/);
    await expect(page.locator(".tuner-note")).toHaveText("–");
    await page.waitForTimeout(800);
    await expect(page.locator(".tuner-note")).toHaveText("–");      // still paused
    await expect(page.locator('.peg[data-midi="55"]')).not.toHaveClass(/playing/, { timeout: 5000 });
    await expect(page.locator(".tuner-note")).toContainText("La", { timeout: 10_000 });   // resumed
  });

  test("navigating away releases the mic, even while the permission prompt is pending", async ({ page }) => {
    await stubMedia(page, { delayMs: 1200 });
    await goto(page, "accordeur");
    await start(page);
    await page.evaluate(() => (location.hash = "#"));
    await page.waitForTimeout(2500);
    expect(await micState(page)).toEqual({ status: "idle", owners: 0 });
    // and when it was live
    await page.evaluate(() => (location.hash = "#accordeur"));
    await start(page);
    await expect(page.locator(".tuner-note")).toContainText("La", { timeout: 15_000 });
    await page.evaluate(() => (location.hash = "#"));
    await expect.poll(() => micState(page)).toEqual({ status: "idle", owners: 0 });
  });

  test("a mic lost mid-run is shown to the user", async ({ page }) => {
    await goto(page, "accordeur");
    await start(page);
    await expect(page.locator(".tuner-note")).toContainText("La", { timeout: 15_000 });
    await page.evaluate(() => window.__violon.ctx.mic.stream.getTracks().forEach(t => { t.stop(); t.dispatchEvent(new Event("ended")); }));
    await expect(page.locator(".status.error")).toContainText("micro");
    await expect(page.getByRole("button", { name: "Démarrer" })).toBeEnabled();
    expect((await micState(page)).owners).toBe(0);
  });
});

test.describe("accordeur — errors", () => {
  test("permission denied shows a friendly message with a next step", async ({ page }) => {
    await stubMedia(page, { reject: "NotAllowedError" });
    await goto(page, "accordeur");
    await start(page);
    await expect(page.locator(".status.error")).toContainText("Accès au micro refusé");
    await expect(page.locator(".status.error")).toContainText("réessayez");
    await expect(page.getByRole("button", { name: "Démarrer" })).toBeEnabled();
    expect((await micState(page)).owners).toBe(0);
  });
  test("no microphone shows a friendly message with a next step", async ({ page }) => {
    await stubMedia(page, { reject: "NotFoundError" });
    await goto(page, "accordeur");
    await start(page);
    await expect(page.locator(".status.error")).toContainText("Aucun micro détecté");
    await expect(page.locator(".status.error")).toContainText("réessayez");
  });
});

test.describe("accordeur — layout @mobile", () => {
  test("fits the viewport and stays usable", async ({ page }, info) => {
    await goto(page, "accordeur");
    await start(page);
    await expect(page.locator(".tuner-note")).toContainText("La", { timeout: 15_000 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    await page.screenshot({ path: `/tmp/claude-1000/x/tuner-${info.project.name}.png` });
  });
});
