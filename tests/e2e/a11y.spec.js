// Accessibility: axe-core (WCAG 2.0/2.1/2.2 A + AA) on every route, plus keyboard behaviour.
import { test, expect } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import { trackErrors, goto } from "./helpers.js";

const TAGS = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"];

// Known violations in files owned by other units. Format: route label -> rule ids.
// Keep empty when possible; the coordinator re-enables after merging (name the owner unit).
const ALLOW = {
  // unit 4 (js/features/tuner.js): string-peg buttons have aria-label "Écouter la corde de Sol" but a visible
  // text of "Sol 196 Hz" -> the accessible name must start with / contain the visible text (WCAG 2.5.3).
  accordeur: ["label-content-name-mismatch"],
};

const ROUTES = [
  ["accueil", "accueil", "h1"],
  ["accordeur", "accordeur", ".tuner-note"],
  ["entrainement/gammes", "entrainement/gammes", "#view-entrainement .card"],
  ["entrainement/exercices", "entrainement/exercices", "#view-entrainement .card"],
  ["jouer (bibliothèque)", "jouer", "#view-jouer"],
  ["jouer/ode-a-la-joie?demo", "jouer/ode-a-la-joie?demo", "#view-jouer canvas"],
  ["repertoire", "repertoire", ".rep-list li"],
  ["progres", "progres", "#view-progres"],
];

async function audit(page, label) {
  const results = await new AxeBuilder({ page }).withTags(TAGS).analyze();
  const allowed = ALLOW[label] || ALLOW[label.split(/[ (/]/)[0]] || [];
  const violations = results.violations.filter(v => !allowed.includes(v.id));
  const summary = violations.map(v => `${v.id} (${v.impact}): ${v.nodes.slice(0, 4).map(n => n.target.join(" ")).join(" | ")}`);
  expect(summary, `axe violations on ${label}`).toEqual([]);
}

for (const [label, hash, ready] of ROUTES) {
  test(`axe: ${label} @mobile`, async ({ page }) => {
    const errors = trackErrors(page);
    await goto(page, hash);
    await expect(page.locator(ready).first()).toBeVisible();
    await page.waitForTimeout(400); // let the fade-in animation settle (contrast is computed on final colours)
    await audit(page, label);
    expect(errors).toEqual([]);
  });
}

test("axe: settings dialog open @mobile", async ({ page }) => {
  await goto(page, "accueil");
  await page.locator("#settingsBtn").click();
  await expect(page.locator("dialog[open]")).toBeVisible();
  await page.waitForTimeout(400);
  await audit(page, "settings");
});

test("keyboard: Tab reaches skip link, brand, every menu item, settings, then the screen", async ({ page }) => {
  await goto(page, "accueil");
  await expect(page.locator("h1")).toBeVisible();
  const seen = [];
  for (let i = 0; i < 9; i++) {
    await page.keyboard.press("Tab");
    seen.push(await page.evaluate(() => {
      const e = document.activeElement;
      return e.getAttribute("aria-label") || e.textContent.trim().slice(0, 30);
    }));
  }
  expect(seen[0]).toBe("Aller au contenu");
  expect(seen[1]).toMatch(/accueil/);
  for (const name of ["Accordeur", "Entraînement", "Jouer", "Répertoire", "Progrès"]) expect(seen.join("|")).toContain(name);
  expect(seen.join("|")).toContain("Réglages");
});

test("keyboard: focus is visible on the menu links", async ({ page }) => {
  await goto(page, "accueil");
  await page.keyboard.press("Tab"); await page.keyboard.press("Tab"); await page.keyboard.press("Tab");
  const outline = await page.evaluate(() => getComputedStyle(document.activeElement).outlineStyle);
  expect(outline).not.toBe("none");
});

test("pills: arrow keys move and select, roving tabindex, Home/End", async ({ page }) => {
  await goto(page, "accueil");
  await page.locator("#settingsBtn").click();
  const radios = page.locator('dialog [role="radiogroup"] [role="radio"]');
  const n = await radios.count();
  expect(n).toBeGreaterThanOrEqual(2);
  const checkedIdx = async () => radios.evaluateAll(els => els.findIndex(e => e.getAttribute("aria-checked") === "true"));
  const tabbable = async () => radios.evaluateAll(els => els.filter(e => e.tabIndex === 0).length);
  expect(await tabbable()).toBe(1);
  const start = await checkedIdx();
  await radios.nth(start).focus();
  await page.keyboard.press("ArrowRight");
  expect(await checkedIdx()).toBe((start + 1) % n);
  await expect(radios.nth((start + 1) % n)).toBeFocused();
  await page.keyboard.press("End");
  expect(await checkedIdx()).toBe(n - 1);
  await page.keyboard.press("Home");
  expect(await checkedIdx()).toBe(0);
  await page.keyboard.press("ArrowLeft");
  expect(await checkedIdx()).toBe(n - 1);
  expect(await tabbable()).toBe(1);
  // unchecked radios expose aria-checked="false" (not a missing attribute)
  expect(await radios.evaluateAll(els => els.every(e => ["true", "false"].includes(e.getAttribute("aria-checked"))))).toBe(true);
});

test("dialog: Escape closes it and focus returns to the settings button", async ({ page }) => {
  await goto(page, "accueil");
  const btn = page.locator("#settingsBtn");
  await btn.focus();
  await page.keyboard.press("Enter");
  await expect(page.locator("dialog[open]")).toBeVisible();
  // focus stays trapped inside the modal
  for (let i = 0; i < 12; i++) {
    await page.keyboard.press("Tab");
    // Tab may momentarily leave the page for browser chrome (activeElement = body) but never reaches background content.
    expect(await page.evaluate(() => document.activeElement === document.body || !!document.activeElement.closest("dialog"))).toBe(true);
  }
  await page.keyboard.press("Escape");
  await expect(page.locator("dialog")).toHaveCount(0);
  await expect(btn).toBeFocused();
});

test("toggle chips expose aria-pressed true/false in the repertoire", async ({ page }) => {
  await goto(page, "repertoire");
  const chips = page.locator(".chip-btn");
  await expect(chips.first()).toBeVisible();
  const states = await chips.evaluateAll(els => els.map(e => e.getAttribute("aria-pressed")));
  expect(states.every(s => s === "true" || s === "false")).toBe(true);
  expect(states).toContain("false");
});

test("touch targets: menu, settings button and pills are at least 44px @mobile", async ({ page }) => {
  await goto(page, "accueil");
  await expect(page.locator("h1")).toBeVisible();
  for (const loc of [page.locator("#menu a"), page.locator("#settingsBtn")]) {
    for (const box of await loc.evaluateAll(els => els.map(e => { const r = e.getBoundingClientRect(); return [r.width, r.height]; }))) {
      expect(box[0]).toBeGreaterThanOrEqual(44);
      expect(box[1]).toBeGreaterThanOrEqual(44);
    }
  }
});

test("reflow: no horizontal scroll at 320px wide @mobile", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 640 });
  for (const hash of ["accueil", "accordeur", "entrainement/gammes", "jouer", "repertoire", "progres"]) {
    await goto(page, hash);
    await page.waitForTimeout(300);
    const over = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    expect(over, `horizontal overflow on #${hash}`).toBeLessThanOrEqual(0);
  }
});

test("reduced motion: animations are neutralised", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await goto(page, "accueil");
  const d = await page.evaluate(() => parseFloat(getComputedStyle(document.querySelector(".view")).animationDuration));
  expect(d).toBeLessThan(0.01);
});

test("errors toasts persist until dismissed, info toasts auto-dismiss", async ({ page }) => {
  await goto(page, "accueil");
  await expect(page.locator("h1")).toBeVisible();
  await page.evaluate(async () => {
    const { toast } = await import("./js/core/ui.js");
    toast("Oups", { kind: "error" });
    toast("Info", { kind: "info", ms: 300 });
  });
  await expect(page.locator("#toasts")).toHaveAttribute("aria-live", "polite");
  await expect(page.locator(".toast.info")).toHaveCount(0, { timeout: 3000 });
  await expect(page.locator(".toast.error")).toHaveCount(1);
  await page.locator(".toast.error .toast-close").click();
  await expect(page.locator(".toast.error")).toHaveCount(0);
});
