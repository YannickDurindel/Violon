// End-to-end tests of the PDF-strips scroller ("Jouer" > a piece without verified notes).
import { test, expect } from "@playwright/test";
import { goto, hasHorizontalOverflow } from "./helpers.js";

// data/songs/index.json (optional OCR songs) is allowed to 404: that is the "no OMR songs yet" case.
const trackErrors = page => {
  const errors = [];
  page.on("pageerror", e => errors.push("pageerror: " + e.message));
  page.on("console", m => { if (m.type() === "error" && !/status of 404/.test(m.text())) errors.push("console: " + m.text()); });
  return errors;
};

const PIECE = "jouer/canon-pachelbel";

/** Current x translation of the scrolling track, in css px. */
const trackX = page => page.locator(".sp-track").evaluate(el => new DOMMatrix(getComputedStyle(el).transform).m41);
const speedOf = async page => Number(await page.locator(".sp-viewport").getAttribute("data-speed"));
const stateOf = page => page.locator(".strip-player").getAttribute("data-state");

async function open(page) {
  await goto(page, PIECE);
  await expect(page.locator(".strip-player")).toBeVisible();
  await expect(page.locator(".sp-strip")).not.toHaveCount(0);
  await expect.poll(() => page.locator(".sp-strip").first().evaluate(i => i.complete && i.naturalWidth > 0)).toBe(true);
}

/** Measure the scroll speed (css px/s) over `ms`. */
async function measure(page, ms = 1200) {
  const t0 = Date.now(), x0 = await trackX(page);
  await page.waitForTimeout(ms);
  const x1 = await trackX(page), dt = (Date.now() - t0) / 1000;
  return (x0 - x1) / dt;
}

test("the Canon opens the strips of the user's own PDF and scrolls at the tempo speed", async ({ page }) => {
  const errors = trackErrors(page);
  await open(page);
  await expect(page.getByRole("heading", { level: 1 })).toContainText("Canon");
  await expect(page.locator(".sp-strip").first()).toHaveAttribute("alt", /Partition de Canon.*ligne 1/);
  expect(await stateOf(page)).toBe("idle");

  await page.getByRole("button", { name: "Démarrer" }).click();
  await expect.poll(() => stateOf(page), { timeout: 8000 }).toBe("countin");
  await expect.poll(() => stateOf(page), { timeout: 8000 }).toBe("playing");

  const expected = await speedOf(page);
  expect(expected).toBeGreaterThan(20);
  const v = await measure(page);
  expect(v).toBeGreaterThan(expected * 0.8);
  expect(v).toBeLessThan(expected * 1.2);

  // pause stops it, resume restarts it
  await page.getByRole("button", { name: "Pause" }).click();
  await expect.poll(() => stateOf(page)).toBe("paused");
  const px = await trackX(page);
  await page.waitForTimeout(500);
  expect(Math.abs((await trackX(page)) - px)).toBeLessThan(1);
  await page.getByRole("button", { name: "Reprendre" }).click();
  await expect.poll(() => stateOf(page)).toMatch(/playing|countin/);

  // a faster tempo scrolls faster (preset 120 vs the 80 default)
  await page.locator(".sp-options .chip-btn", { hasText: /^120$/ }).click();
  await expect.poll(() => speedOf(page)).toBeCloseTo(expected * 1.5, 0);
  await expect.poll(() => stateOf(page)).toBe("playing");
  const v2 = await measure(page);
  expect(v2).toBeGreaterThan(v * 1.3);

  await page.getByRole("button", { name: "Arrêter" }).click();
  await expect.poll(() => stateOf(page)).toBe("idle");
  expect(errors).toEqual([]);
});

test("tap, line buttons and keyboard move the reading line; the time signature changes the speed", async ({ page }) => {
  const errors = trackErrors(page);
  await open(page);
  const bar = () => page.locator(".sp-bar").innerText();
  expect(await bar()).toMatch(/Mesure 1 \//);
  await page.getByRole("button", { name: "Avancer d'une ligne" }).click();
  await expect.poll(bar).not.toMatch(/Mesure 1 \//);
  const afterLine = await trackX(page);
  expect(afterLine).toBeLessThan(0);
  await page.getByRole("button", { name: "Reculer d'une ligne" }).click();
  await expect.poll(bar).toMatch(/Mesure 1 \//);
  // keyboard: Right = next bar
  await page.locator(".sp-viewport").focus();
  await page.keyboard.press("ArrowRight");
  await expect.poll(bar).toMatch(/Mesure 2 \//);
  // click on the music jumps to that bar
  const box = await page.locator(".sp-viewport").boundingBox();
  await page.mouse.click(box.x + box.width * 0.9, box.y + box.height / 2);
  await expect.poll(async () => Number((await bar()).match(/Mesure (\d+)/)[1])).toBeGreaterThan(2);
  // 3/4: a bar is shorter, so the speed is higher at the same bpm
  const s44 = await speedOf(page);
  await page.getByLabel("Signature rythmique").selectOption("3/4");
  expect(await speedOf(page)).toBeCloseTo(s44 * (4 / 3), 0);
  expect(errors).toEqual([]);
});

test("the library lists every piece and the PDF chip is shown; search spans all categories", async ({ page }) => {
  await goto(page, "jouer");
  await expect(page.locator(".song-card").first()).toBeVisible();
  expect(await page.locator(".song-card").count()).toBeGreaterThan(150);
  await page.getByLabel("Rechercher un morceau").fill("pachelbel");
  await expect(page.locator(".song-card", { hasText: "Canon" }).first()).toBeVisible();
  await page.locator('.chip-btn', { hasText: "Pop & films" }).click();
  await expect(page.locator('.chip-btn[aria-pressed="true"]')).toHaveText("Pop & films");
});

test("a piece with notes offers the PDF as an alternative view @mobile", async ({ page }) => {
  const errors = trackErrors(page);
  await goto(page, "jouer/ode-a-la-joie");
  await expect(page.getByRole("radio", { name: /Partition originale/ })).toBeVisible();
  await page.getByRole("radio", { name: /Partition originale/ }).click();
  await expect(page.locator(".strip-player")).toBeVisible();
  await expect(page.locator(".sp-strip").first()).toBeVisible();
  expect(await hasHorizontalOverflow(page)).toBe(false);
  await page.getByRole("radio", { name: /Notes/ }).click();
  await expect(page.locator(".stage-box")).toBeVisible();
  expect(errors).toEqual([]);
});

test("strips work on a phone @mobile", async ({ page }) => {
  const errors = trackErrors(page);
  await open(page);
  expect(await hasHorizontalOverflow(page)).toBe(false);
  const staff = await page.locator(".sp-strip").first().evaluate(i => i.getBoundingClientRect().height);
  expect(staff).toBeGreaterThan(60);
  await page.getByRole("button", { name: "Démarrer" }).click();
  await expect.poll(() => stateOf(page), { timeout: 8000 }).toBe("playing");
  expect(await measure(page, 800)).toBeGreaterThan(10);
  expect(errors).toEqual([]);
});
