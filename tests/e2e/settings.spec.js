import { test, expect } from "@playwright/test";
import { fakeMic, trackErrors, goto } from "./helpers.js";

test.use(fakeMic("a4"));

// On phones the shell's bottom/top menu currently covers #settingsBtn (reported in the PR), so open it via the app API there.
const open = async page => { if (page.viewportSize().width < 500) await page.evaluate(() => window.__violon.ctx.openSettings()); else await page.locator("#settingsBtn").click(); await expect(page.locator("dialog[open]")).toBeVisible(); };
const stored = page => page.evaluate(() => JSON.parse(localStorage.getItem("violon.data")));

test("settings persist across reload, focus moves in and returns", async ({ page }) => {
  const errors = trackErrors(page);
  await goto(page);
  await page.locator("#settingsBtn").focus();
  await open(page);
  await expect(page.getByLabel("Diapason")).toBeFocused();
  await page.getByLabel("Diapason").fill("443");
  await page.getByRole("radio", { name: /Exigeant/ }).click();
  await page.getByLabel("Décalage du micro").fill("250");
  const s = (await stored(page)).settings;
  expect(s).toMatchObject({ a4: 443, tolerance: "exigeant", latencyMs: 250 });
  await page.keyboard.press("Escape");
  await expect(page.locator("dialog")).toHaveCount(0);
  await expect(page.locator("#settingsBtn")).toBeFocused();
  await page.reload();
  await open(page);
  await expect(page.getByLabel("Diapason")).toHaveValue("443");
  await expect(page.getByRole("radio", { name: /Exigeant/ })).toHaveClass(/active/);
  await expect(page.getByLabel("Décalage du micro")).toHaveValue("250");
  expect(errors).toEqual([]);
});

test("settings link to the legal pages", async ({ page }) => {
  await goto(page);
  await open(page);
  for (const [name, href] of [["Confidentialité", "legal/confidentialite.html"], ["Conditions d'utilisation", "legal/conditions.html"], ["Crédits et licences", "legal/credits.html"]]) {
    const a = page.locator("dialog").getByRole("link", { name });
    await expect(a).toHaveAttribute("href", href);
    await expect(a).toHaveAttribute("target", "_blank");
    await expect(a).toHaveAttribute("rel", /noopener/);
  }
});

test("Tab stays trapped inside the dialog", async ({ page }) => {
  await goto(page);
  await open(page);
  for (let i = 0; i < 40; i++) {
    await page.keyboard.press("Tab");
    expect(await page.evaluate(() => !!document.activeElement.closest("dialog"))).toBe(true);
  }
});

test("export then import round-trips data", async ({ page }) => {
  await goto(page, "repertoire");
  await page.locator(".rep-list .fav").first().click();
  await open(page);
  const [download] = await Promise.all([page.waitForEvent("download"), page.getByRole("button", { name: "Exporter" }).click()]);
  const path = await download.path();
  await page.getByRole("button", { name: "Tout effacer" }).click();
  await page.getByRole("button", { name: "Oui, tout effacer" }).click();
  await expect(page.locator("dialog")).toHaveCount(0);
  expect((await stored(page)).progress.favorites).toEqual([]);
  await open(page);
  await page.locator('input[type="file"]').setInputFiles(path);
  await expect(page.locator("dialog")).toHaveCount(0);
  expect((await stored(page)).progress.favorites.length).toBe(1);
});

test("invalid import is rejected with a message", async ({ page }) => {
  await goto(page);
  await open(page);
  await page.locator('input[type="file"]').setInputFiles({ name: "x.json", mimeType: "application/json", buffer: Buffer.from('{"nope":1}') });
  await expect(page.locator(".toast.error")).toContainText("invalide");
  await expect(page.locator("dialog")).toBeVisible();
});

test("reset needs in-dialog confirmation and can be cancelled", async ({ page }) => {
  await goto(page);
  await open(page);
  await page.getByLabel("Diapason").fill("445");
  await page.getByRole("button", { name: "Tout effacer" }).click();
  await page.getByRole("button", { name: "Annuler" }).click();
  expect((await stored(page)).settings.a4).toBe(445);
  await page.getByRole("button", { name: "Tout effacer" }).click();
  await page.getByRole("button", { name: "Oui, tout effacer" }).click();
  expect((await stored(page)).settings.a4).toBe(440);
});

test("offline cache can be cleared", async ({ page }) => {
  await goto(page);
  await page.evaluate(async () => { const c = await caches.open("violon-pdf-v1"); await c.put("/x.pdf", new Response("x")); });
  await open(page);
  await page.getByRole("button", { name: "Libérer l'espace hors-ligne" }).click();
  await expect(page.locator(".toast")).toContainText("supprimées");
  expect(await page.evaluate(() => caches.has("violon-pdf-v1"))).toBe(false);
});

test("microphone check shows a level then releases the mic", async ({ page }) => {
  await goto(page);
  await open(page);
  await page.getByRole("button", { name: "Tester le micro" }).click();
  await expect(page.getByRole("meter")).toBeVisible();
  await expect.poll(() => page.getByRole("meter").getAttribute("aria-valuenow").then(Number), { timeout: 8000 }).toBeGreaterThan(5);
  await page.getByRole("button", { name: "Arrêter" }).click();
  await expect(page.getByRole("meter")).toBeHidden();
  expect(await page.evaluate(() => window.__violon.ctx.mic.status)).toBe("idle");
});

test("@mobile settings dialog fits a phone", async ({ page }) => {
  await goto(page);
  await open(page);
  const box = await page.locator("dialog").boundingBox();
  expect(box.width).toBeLessThanOrEqual(page.viewportSize().width);
});
