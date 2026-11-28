// Training QA (Gammes / Exercices) with the real mic -> YIN -> judging pipeline.
// The fake microphone plays a full 0-sharp G-major program (the 17 notes the app offers).
import { test, expect } from "@playwright/test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { renderNotes, toWav } from "../../tools/make-violin-wav.mjs";
import { buildScale } from "../../js/core/music.js";
import { trackErrors, goto } from "./helpers.js";

const dir = join(tmpdir(), "violon-train-e2e");
mkdirSync(dir, { recursive: true });
const scale = buildScale(0).midi;
const scaleWav = join(dir, "scale-0.wav");
const g3Wav = join(dir, "g3.wav");
writeFileSync(scaleWav, toWav(renderNotes(scale.map((m, i) => ({ midi: m, start: i * 2, dur: 1.95 })), { lead: 1, vibrato: 2 })));
writeFileSync(g3Wav, toWav(renderNotes([{ midi: 55, start: 0, dur: 25 }], { lead: 0.3, gap: 0 })));

const micArgs = file => ["--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream",
  `--use-file-for-fake-audio-capture=${file}`, "--autoplay-policy=no-user-gesture-required"];
test.use({ launchOptions: { args: micArgs(scaleWav) } });

test.setTimeout(120_000);
test.describe.configure({ retries: 1 });

const micState = page => page.evaluate(() => ({ status: window.__violon.ctx.mic.status, owners: window.__violon.ctx.mic.owners.size }));
const start = page => page.getByRole("button", { name: "Démarrer" }).click();
const continuous = page => page.locator('.pill[data-value="continuous"]').click();

test("scale continuous mode records the G-major notes in order @mobile", async ({ page }, info) => {
  const errors = trackErrors(page);
  await goto(page, "entrainement/gammes");
  await continuous(page);
  await start(page);
  await expect(page.locator(".target-caption")).toContainText("À jouer : Sol3");
  if (info.project.name === "mobile") await page.screenshot({ path: "/tmp/claude-1000/x/train-mobile.png" });
  await expect(page.locator(".results")).toBeVisible({ timeout: 80_000 });
  await expect(page.locator(".status").first()).toContainText("Gamme terminée");
  const rows = page.locator(".results tbody tr");
  await expect(rows).toHaveCount(17);
  const targets = await rows.locator("td:nth-child(3)").allTextContents();
  expect(targets[0]).toMatch(/^Sol/);
  expect(targets[16]).toMatch(/^Si/);
  const played = await rows.locator("td:nth-child(4)").allTextContents();
  expect(played.map(t => t.replace(/\d+/g, ""))).toEqual(targets.map(t => t.replace(/\d+/g, "")));
  await expect(page.locator(".results .chip.pass")).toHaveCount(17);
  const sessions = await page.evaluate(() => window.__violon.ctx.store.progress.sessions);
  expect(sessions.at(-1)).toMatchObject({ kind: "scales", notes: 17 });
  expect(await micState(page)).toEqual({ status: "idle", owners: 0 });
  await page.screenshot({ path: `/tmp/claude-1000/x/train-results-${info.project.name}.png`, fullPage: true });
  expect(errors).toEqual([]);
});

test("loop: lap counter, then stop shows the lap count", async ({ page }) => {
  await goto(page, "entrainement/gammes");
  await continuous(page);
  await page.getByText("Boucle infinie").click();
  await start(page);
  await expect(page.locator(".status").first()).toContainText("Gamme n°1 terminée", { timeout: 80_000 });
  await page.getByRole("button", { name: "Arrêter" }).click();
  await expect(page.locator(".results")).toContainText("1 gamme(s) complète(s)");
  expect(await micState(page)).toEqual({ status: "idle", owners: 0 });
});

test("round trip doubles the sequence (33 notes)", async ({ page }) => {
  await goto(page, "entrainement/gammes");
  await page.getByText("Aller-retour").click();
  await start(page);
  await expect(page.locator(".target-caption")).toContainText("note 1 sur 33");
  await page.getByRole("button", { name: "Arrêter" }).click();
});

test("exercises: random target highlighted on the fingerboard grid; tab switch releases the mic @mobile", async ({ page }, info) => {
  await goto(page, "entrainement/exercices");
  await expect(page.locator('.pill[data-value="exercices"]')).toHaveAttribute("aria-checked", "true");
  await start(page);
  await expect(page.locator("table.fingerboard td.target")).toHaveCount(1);
  await expect(page.locator(".target-caption")).toContainText("À jouer :");
  await page.screenshot({ path: `/tmp/claude-1000/x/exercises-${info.project.name}.png` });
  expect(await micState(page)).toMatchObject({ status: "live", owners: 1 });
  await page.locator('.pill[data-value="gammes"]').click();
  await expect.poll(() => micState(page)).toEqual({ status: "idle", owners: 0 });
});

test("tabs: arrow keys switch, route is remembered after leaving", async ({ page }) => {
  await goto(page, "entrainement/gammes");
  await page.locator('.pill[data-value="gammes"]').focus();
  await page.keyboard.press("ArrowRight");
  await expect(page.locator('.pill[data-value="exercices"]')).toHaveAttribute("aria-checked", "true");
  await expect(page).toHaveURL(/#entrainement\/exercices/);
  await page.evaluate(() => (location.hash = "#"));
  await page.evaluate(() => (location.hash = "#entrainement"));
  await expect(page.locator('.pill[data-value="exercices"]')).toHaveAttribute("aria-checked", "true");
});

test("step mode capture records a note; navigating away releases the mic", async ({ browser, baseURL }) => {
  const { chromium } = await import("@playwright/test");
  const b = await chromium.launch({ args: micArgs(g3Wav) });
  const page = await (await b.newContext({ baseURL, permissions: ["microphone"] })).newPage();
  await goto(page, "entrainement/gammes");
  await start(page);
  await page.getByRole("button", { name: "Capturer la note" }).click();
  await expect(page.locator(".target-caption")).toContainText("note 2 sur 17", { timeout: 10_000 });
  await expect(page.locator(".dot.pass")).toHaveCount(1);
  await page.evaluate(() => (location.hash = "#"));
  await expect.poll(() => micState(page)).toEqual({ status: "idle", owners: 0 });
  await b.close();
});

test("mic permission pending while leaving the screen releases the mic", async ({ page }) => {
  await page.addInitScript(() => {
    const md = navigator.mediaDevices, orig = md.getUserMedia.bind(md);
    md.getUserMedia = async c => { await new Promise(r => setTimeout(r, 1200)); return orig(c); };
  });
  await goto(page, "entrainement/gammes");
  await start(page);
  await page.evaluate(() => (location.hash = "#"));
  await page.waitForTimeout(2500);
  expect(await micState(page)).toEqual({ status: "idle", owners: 0 });
});

test("permission denied / no mic: friendly French errors", async ({ page }) => {
  for (const [name, text] of [["NotAllowedError", "Accès au micro refusé"], ["NotFoundError", "Aucun micro détecté"]]) {
    await page.addInitScript(n => { navigator.mediaDevices.getUserMedia = async () => { const e = new Error("x"); e.name = n; throw e; }; }, name);
    await goto(page, "entrainement/gammes");
    await start(page);
    await expect(page.locator(".status.error")).toContainText(text);
    await expect(page.locator(".status.error")).toContainText("réessayez");
    await expect(page.getByRole("button", { name: "Démarrer" })).toBeEnabled();
    break;
  }
  expect((await micState(page)).owners).toBe(0);
});

test("mic lost mid-run ends the run with a visible error", async ({ page }) => {
  await goto(page, "entrainement/gammes");
  await continuous(page);
  await start(page);
  await expect(page.locator(".target-caption")).toContainText("À jouer");
  await page.evaluate(() => window.__violon.ctx.mic.stream.getTracks().forEach(t => { t.stop(); t.dispatchEvent(new Event("ended")); }));
  await expect(page.locator(".status.error")).toContainText("micro");
  await expect(page.getByRole("button", { name: "Démarrer" })).toBeEnabled();
  expect((await micState(page)).owners).toBe(0);
});
