import { test, expect } from "@playwright/test";
import { trackErrors, goto } from "./helpers.js";

test("search is accent-insensitive and matches composers", async ({ page }) => {
  const errors = trackErrors(page);
  await goto(page, "repertoire");
  const items = page.locator(".rep-list li .rep-item");
  await expect(items.first()).toBeVisible();
  const total = await items.count();
  expect(total).toBeGreaterThan(100);
  const search = page.getByRole("searchbox");
  await search.fill("accolay");                 // composer derived from the title
  await expect(items.first()).toContainText("Accolay");
  const n = await items.count();
  expect(n).toBeGreaterThan(0);
  await search.fill("ACCOLAY concerto");
  expect(await items.count()).toBeGreaterThan(0);
  await search.fill("noel");                    // category "Noël" without the accent
  expect(await items.count()).toBeGreaterThan(0);
  await search.fill("zzzzqq");
  await expect(page.locator(".rep-list .empty")).toContainText("Aucun morceau");
  expect(errors).toEqual([]);
});

test("every filter chip filters and exposes aria-pressed", async ({ page }) => {
  await goto(page, "repertoire");
  const items = page.locator(".rep-list li .rep-item");
  await expect(items.first()).toBeVisible();
  const total = await items.count();
  const chips = page.locator(".chip-btn");
  const n = await chips.count();
  expect(n).toBeGreaterThanOrEqual(8);
  for (let i = 0; i < n; i++) {
    const chip = chips.nth(i);
    await chip.click();
    await expect(chip).toHaveAttribute("aria-pressed", "true");
    await expect(page.locator('.chip-btn[aria-pressed="true"]')).toHaveCount(1);
    await expect(page.locator('.chip-btn[aria-pressed="false"]')).toHaveCount(n - 1);
    const id = await chip.getAttribute("data-filter");
    if (id === "fav") await expect(page.locator(".rep-list .empty")).toContainText("Pas encore de favori");
    else if (id === "all") await expect(items).toHaveCount(total);
    else expect(await items.count()).toBeGreaterThan(0);
    if (id === "play") await expect(page.locator(".rep-list li").first().getByRole("link", { name: /Jouer/ })).toBeVisible();
    if (id !== "all") expect(await items.count()).toBeLessThan(total);
  }
});

test("favourites persist across reload and the label updates", async ({ page }) => {
  await goto(page, "repertoire");
  const first = page.locator(".rep-list li").first();
  const fav = first.locator(".fav");
  await expect(fav).toHaveAttribute("aria-pressed", "false");
  await expect(fav).toHaveAttribute("aria-label", /^Ajouter aux favoris/);
  await fav.click();
  await expect(fav).toHaveAttribute("aria-pressed", "true");
  await expect(fav).toHaveAttribute("aria-label", /^Retirer des favoris/);
  await page.reload();
  await page.locator('.chip-btn[data-filter="fav"]').click();
  await expect(page.locator(".rep-list li")).toHaveCount(1);
  await expect(page.locator(".rep-list .fav")).toHaveAttribute("aria-pressed", "true");
  await page.locator(".rep-list .fav").click();     // unfavourite inside the favourites filter
  await expect(page.locator(".rep-list .empty")).toContainText("Pas encore de favori");
});

test("a PDF link targets the right file, and Jouer navigates", async ({ page }) => {
  await goto(page, "repertoire");
  await page.getByRole("searchbox").fill("accolay");
  const link = page.locator(".rep-item").first();
  await expect(link).toHaveAttribute("href", "Partitions/vsm-accolay-violin-concerto-1-violin.pdf");
  await expect(link).toHaveAttribute("target", "_blank");
  const res = await page.request.get(await link.evaluate(a => a.href));
  expect(res.ok()).toBe(true);
  expect(res.headers()["content-type"]).toContain("pdf");

  await page.getByRole("searchbox").fill("");
  await page.locator('.chip-btn[data-filter="play"]').click();
  const jouer = page.locator(".rep-list li").first().getByRole("link", { name: /Jouer/ });
  await jouer.click();
  await expect(page).toHaveURL(/#jouer\/[\w-]+/);
});

test("@mobile repertoire fits a phone screen", async ({ page }) => {
  await goto(page, "repertoire");
  await expect(page.locator(".rep-list li").first()).toBeVisible();
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow).toBeLessThanOrEqual(0);
});
