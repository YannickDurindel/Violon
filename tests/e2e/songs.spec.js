import { test, expect } from "@playwright/test";
import { readFileSync } from "node:fs";
import { trackErrors, goto } from "./helpers.js";

// Every catalogue song (generated scales included) opens in the demo player,
// draws its score on a canvas and raises no console / page error.
const songs = JSON.parse(readFileSync(new URL("../../data/songs.json", import.meta.url), "utf8"));
const ids = [...[0, 1, 2, 3, 4].map(i => `scale-${i}`), ...songs.map(s => s.id)];

test("every catalogue song opens in demo mode without errors", async ({ page }) => {
  test.setTimeout(180_000);
  const errors = trackErrors(page);
  for (const id of ids) {
    await goto(page, `jouer/${id}?demo`);
    const canvas = page.locator("canvas").first();
    await expect(canvas, `canvas for ${id}`).toBeVisible({ timeout: 10_000 });
    const box = await canvas.boundingBox();
    expect(box?.width, `canvas width for ${id}`).toBeGreaterThan(100);
    await expect(page.getByText(/introuvable|impossible de charger/i), `error banner for ${id}`).toHaveCount(0);
  }
  expect(errors, errors.join("\n")).toEqual([]);
});
