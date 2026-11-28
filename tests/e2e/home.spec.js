import { test, expect } from "@playwright/test";
import { trackErrors, goto } from "./helpers.js";

test("first run shows the welcome, which stays dismissed after reload", async ({ page }) => {
  const errors = trackErrors(page);
  await goto(page);
  const welcome = page.getByTestId("welcome");
  await expect(welcome).toBeVisible();
  await expect(page.locator("h1")).toHaveText("Bienvenue");
  await welcome.getByRole("button", { name: "Compris" }).click();
  await expect(welcome).toHaveCount(0);
  await page.reload();
  await expect(page.getByTestId("welcome")).toHaveCount(0);
  await expect(page.locator("h1")).not.toHaveText("Bienvenue");
  expect(errors).toEqual([]);
});

test("repertoire tile shows the real number of scores", async ({ page }) => {
  await goto(page);
  const n = await page.evaluate(() => fetch("data/pieces.json").then(r => r.json()).then(l => l.length));
  await expect(page.locator('a.tile[href="#repertoire"]')).toContainText(`${n} partitions`);
});

test("last-song tile falls back when the song no longer exists", async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem("violon.data", JSON.stringify({ v: 2, progress: { seenWelcome: true, sessions: [], favorites: [],
      songs: { "import-vanished": { accuracy: 50, stars: 1, speed: 1, ts: Date.now(), plays: 1 } } } }));
  });
  await goto(page);
  await expect(page.locator("a.tile.primary")).toHaveAttribute("href", "#jouer/ode-a-la-joie");
  await expect(page.getByTestId("welcome")).toHaveCount(0);
});

test("@mobile home fits a phone", async ({ page }) => {
  await goto(page);
  await expect(page.locator(".tile").first()).toBeVisible();
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow).toBeLessThanOrEqual(0);
});
