// Proves the e2e harness itself works: the app boots, and the FAKE MICROPHONE really
// reaches the pitch detector (the tuner reads the A4 fixture as "La").
import { test, expect } from "@playwright/test";
import { fakeMic, trackErrors, goto, seedStore, readStore } from "./helpers.js";

test.use(fakeMic("a4"));

test("app boots without errors and shows the menu", async ({ page }) => {
  const errors = trackErrors(page);
  await goto(page);
  await expect(page.locator("#menu a")).toHaveCount(5);
  await expect(page.locator("h1").first()).toBeVisible();
  expect(errors).toEqual([]);
});

test("fake microphone → tuner detects A4", async ({ page }) => {
  const errors = trackErrors(page);
  await goto(page, "accordeur");
  await page.getByRole("button", { name: "Démarrer" }).click();
  await expect(page.locator(".tuner-note")).toContainText("La", { timeout: 15_000 });
  await expect(page.locator(".tuner-freq")).toContainText(/44\d\.\d Hz/);
  expect(errors).toEqual([]);
});

test("seedStore pre-populates settings before the app boots", async ({ page }) => {
  await seedStore(page, { settings: { a4: 442 }, progress: { seenWelcome: true } });
  await goto(page);
  await expect(page.locator("h1").first()).toBeVisible();
  const data = await readStore(page);
  expect(data.settings.a4).toBe(442);
  await expect(page.getByText("Avant de commencer")).toHaveCount(0);
});
