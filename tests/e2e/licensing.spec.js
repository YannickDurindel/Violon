import { test, expect } from "@playwright/test";
import { readFile } from "node:fs/promises";
import { goto, trackErrors } from "./helpers.js";

test.use({ serviceWorkers: "block" });

const pieces = JSON.parse(await readFile(new URL("../../data/pieces.json", import.meta.url), "utf8"));
const restricted = pieces.filter(p => p.license === "restricted");
const free = pieces.filter(p => p.license !== "restricted");

/** Serves js/config.js with the flag forced to `value`. */
async function forceFlag(page, value) {
  await page.route("**/js/config.js", async route => {
    const res = await route.fetch();
    const body = (await res.text()).replace(/showRestrictedScores:\s*(true|false)/, `showRestrictedScores: ${value}`);
    await route.fulfill({ response: res, body });
  });
}

const countOf = async page => parseInt((await page.locator("p[aria-live=polite]").first().innerText()).match(/\d+/)[0], 10);

test("flag on: restricted scores are listed", async ({ page }) => {
  const errors = trackErrors(page);
  await forceFlag(page, true);
  await goto(page, "repertoire");
  await expect(page.locator(".rep-item").first()).toBeVisible();
  await expect.poll(() => countOf(page)).toBe(pieces.length);
  await page.getByRole("searchbox").fill("Titanic");
  await expect(page.locator(".rep-item", { hasText: "TITANIC" }).or(page.locator(".rep-item", { hasText: "Titanic" })).first()).toBeVisible();
  expect(errors).toEqual([]);
});

test("flag off (commercial build): no restricted title is visible and the count shrinks", async ({ page }) => {
  const errors = trackErrors(page);
  await forceFlag(page, false);
  await goto(page, "repertoire");
  await expect(page.locator(".rep-item").first()).toBeVisible();
  await expect.poll(() => countOf(page)).toBe(free.length);
  expect(free.length).toBeLessThan(pieces.length);
  // the "Libres de droits" chip is pointless in this build
  await expect(page.getByRole("button", { name: "Libres de droits" })).toHaveCount(0);
  const titles = await page.locator(".rep-item").evaluateAll(els => els.map(e => e.firstChild.textContent));
  for (const p of restricted) expect(titles, p.title).not.toContain(p.title);
  // searching for a restricted piece finds nothing
  const search = page.getByRole("searchbox");
  for (const q of ["Titanic", "Harry Potter", "Shallow", "La vie en rose"]) {
    await search.fill(q);
    await expect(page.locator(".rep-item")).toHaveCount(0);
  }
  // the category filters never leak restricted pieces either
  await search.fill("");
  await page.getByRole("button", { name: "Pop & films" }).click();
  await expect(page.locator(".rep-item")).toHaveCount(0);
  expect(errors).toEqual([]);
});

test("credits page lists attributions only for shown pieces", async ({ page }) => {
  await forceFlag(page, false);
  await page.goto("legal/credits.html");
  await expect(page.locator("#cc-list li")).toHaveCount(3);
  await expect(page.locator("#cc-list")).toContainText("CC BY-SA");
  await expect(page.locator("#cc-list")).toContainText("Mutopia");
  await expect(page.locator("body")).not.toContainText("Marie Leloup (jouer-du-violon.com)");
  await expect(page.getByText("Partitions à usage personnel")).toHaveCount(0);
});

test("credits page mentions personal-use scores when they are shown", async ({ page }) => {
  await forceFlag(page, true);
  await page.goto("legal/credits.html");
  await expect(page.locator("#cc-list li")).toHaveCount(3);
  await expect(page.getByText("Partitions à usage personnel")).toBeVisible();
});

test("privacy and terms pages load", async ({ page }) => {
  for (const f of ["confidentialite", "conditions"]) {
    const res = await page.goto(`legal/${f}.html`);
    expect(res.ok()).toBe(true);
    await expect(page.locator("h1")).toBeVisible();
  }
});
