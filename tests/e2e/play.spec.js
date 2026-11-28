// End-to-end tests of the "Jouer" screen in real Chromium: library, options, demo run, recap,
// and the REAL pipeline (fake microphone WAV -> YIN -> judging). Written to work with whichever
// renderer loads (staff or bars): nothing here depends on canvas pixels.
import { test, expect, chromium } from "@playwright/test";
import { fakeMic, goto } from "./helpers.js";

// js/play/staff.js may not exist yet (the screen then falls back to the bars): that 404 is expected.
const trackErrors = page => {
  const errors = [];
  page.on("pageerror", e => errors.push("pageerror: " + e.message));
  page.on("console", m => { if (m.type() === "error" && !/status of 404/.test(m.text())) errors.push("console: " + m.text()); });
  return errors;
};

const SONG = "jouer/ode-a-la-joie";

// The default microphone of this file; other fixtures are opened in their own browser (see withMic).
test.use(fakeMic("ode-96"));

/** Run `fn(page)` in a fresh Chromium whose microphone plays another fixture. */
async function withMic(name, baseURL, fn) {
  const browser = await chromium.launch(fakeMic(name).launchOptions);
  try {
    const context = await browser.newContext({ baseURL, permissions: ["microphone"], viewport: { width: 1280, height: 800 } });
    await fn(await context.newPage());
  } finally { await browser.close(); }
}

/** A tiny valid Standard MIDI File: 8 quarter notes at 120 bpm. */
function tinyMidi() {
  const ev = [];
  ev.push(0x00, 0xff, 0x51, 0x03, 0x07, 0xa1, 0x20);               // tempo 500000 us/qn
  for (const n of [67, 69, 71, 72, 74, 76, 74, 72]) ev.push(0x00, 0x90, n, 80, 0x60, 0x80, n, 0);
  ev.push(0x00, 0xff, 0x2f, 0x00);
  const head = [0x4d, 0x54, 0x68, 0x64, 0, 0, 0, 6, 0, 0, 0, 1, 0, 96];
  const len = ev.length;
  return Buffer.from([...head, 0x4d, 0x54, 0x72, 0x6b, (len >>> 24) & 255, (len >>> 16) & 255, (len >>> 8) & 255, len & 255, ...ev]);
}

const setSection = async (page, from, to) => {
  await page.getByLabel("Première mesure").fill(String(from));
  await page.getByLabel("Dernière mesure").fill(String(to));
};
const openOptions = async page => {
  const d = page.locator("details.options");
  if (!(await d.evaluate(el => el.open))) await d.locator("summary").click();
};
const start = page => page.getByRole("button", { name: "Démarrer" }).click();
const recapValues = async page => {
  const score = parseInt(await page.locator(".score-line").innerText(), 10);
  const stars = await page.locator(".recap-stars .star.on").count();
  const text = await page.locator(".results").innerText();
  const cents = Number(/justesse : (\d+)¢/.exec(text)?.[1] ?? NaN);
  return { score, stars, cents, text };
};

test.describe("démo et interface", () => {
  test("bibliothèque, réglages, démo, récapitulatif", async ({ page }) => {
    const errors = trackErrors(page);
    await goto(page, "jouer");
    await page.locator(".song-card", { hasText: "Ode à la joie" }).click();
    await expect(page).toHaveURL(/#jouer\/ode-a-la-joie/);
    await expect(page.locator("h1.title").last()).toContainText("Ode à la joie");
    await openOptions(page);
    await setSection(page, 1, 2);
    await page.getByText("Violoniste virtuel").click();
    await start(page);
    await expect(page.getByRole("button", { name: "Pause" })).toBeVisible();
    await expect(page.getByRole("button", { name: "Arrêter" })).toBeVisible();
    await expect(page.locator(".score-line")).toBeVisible({ timeout: 30_000 });
    expect(await page.locator(".recap-stars .star.on").count()).toBeGreaterThanOrEqual(1);
    await expect(page.getByRole("button", { name: "Démarrer" })).toBeVisible();
    expect(errors).toEqual([]);
  });

  test("clavier : Espace pause/reprise, Échap arrête", async ({ page }) => {
    const errors = trackErrors(page);
    await goto(page, SONG + "?demo");
    await start(page);
    await expect(page.getByRole("button", { name: "Pause" })).toBeVisible();
    await page.locator("body").press("Space");
    await expect(page.locator(".status")).toHaveText("En pause.");
    await expect(page.getByRole("button", { name: "Reprendre" })).toBeVisible();
    await page.locator("body").press("Space");
    await expect(page.locator(".status")).toHaveText("Reprise.");
    await page.waitForTimeout(9000);
    await page.locator("body").press("Escape");
    await expect(page.getByRole("button", { name: "Démarrer" })).toBeVisible();
    await expect(page.getByRole("button", { name: "Arrêter" })).toBeHidden();
    expect(errors).toEqual([]);
  });

  test("quitter l'écran pendant une séance puis revenir remet l'interface au repos", async ({ page }) => {
    const errors = trackErrors(page);
    await goto(page, SONG + "?demo");
    await start(page);
    await expect(page.getByRole("button", { name: "Pause" })).toBeVisible();
    await page.evaluate(() => { location.hash = "#progres"; });
    await expect(page).toHaveURL(/#progres/);
    await expect(page.locator("canvas")).toBeHidden();
    await page.evaluate(() => { location.hash = "#jouer/ode-a-la-joie"; });
    await expect(page.getByRole("button", { name: "Démarrer" })).toBeVisible();
    await expect(page.getByRole("button", { name: "Arrêter" })).toBeHidden();
    expect(errors).toEqual([]);
  });

  test("section et boucle : tour terminé puis arrêt", async ({ page }) => {
    const errors = trackErrors(page);
    await goto(page, SONG + "?demo");
    await openOptions(page);
    await setSection(page, 2, 3);
    await page.getByText("Répéter en boucle").click();
    await start(page);
    await expect(page.locator(".toast", { hasText: /Tour 1/ })).toBeVisible({ timeout: 40_000 });
    await page.locator("body").press("Escape");
    await expect(page.getByRole("button", { name: "Démarrer" })).toBeVisible();
    expect(errors).toEqual([]);
  });

  test("écoute : les réglages sont verrouillés pendant l'aperçu", async ({ page }) => {
    const errors = trackErrors(page);
    await goto(page, SONG);
    await openOptions(page);
    await page.getByRole("button", { name: "Écouter" }).click();
    await expect(page.getByRole("button", { name: "Arrêter l'écoute" })).toBeVisible();
    await expect(page.getByRole("radio", { name: /Attente/ })).toBeDisabled();
    await expect(page.getByLabel("Vitesse")).toBeDisabled();
    await expect(page.getByRole("button", { name: "Démarrer" })).toBeDisabled();
    await page.getByRole("button", { name: "Arrêter l'écoute" }).click();
    await expect(page.getByRole("radio", { name: /Attente/ })).toBeEnabled();
    await expect(page.getByRole("button", { name: "Démarrer" })).toBeEnabled();
    expect(errors).toEqual([]);
  });

  test("vue : Barres sélectionnable au repos, verrouillée pendant la séance", async ({ page }) => {
    const errors = trackErrors(page);
    await goto(page, SONG + "?demo");
    await openOptions(page);
    await page.getByRole("radio", { name: /Barres/ }).click();
    await expect(page.getByRole("radio", { name: /Barres/ })).toHaveAttribute("aria-checked", "true");
    await start(page);
    await expect(page.locator('.pill[data-value="barres"]')).toBeDisabled();
    await page.locator("body").press("Escape");
    await expect(page.locator('.pill[data-value="barres"]')).toBeEnabled();
    expect(errors).toEqual([]);
  });

  test("les flèches changent le mode (groupe radio)", async ({ page }) => {
    await goto(page, SONG);
    await openOptions(page);
    await page.getByRole("radio", { name: /Tempo/ }).focus();
    await page.keyboard.press("ArrowRight");
    await expect(page.getByRole("radio", { name: /Attente/ })).toHaveAttribute("aria-checked", "true");
  });
});

test.describe("import MIDI", () => {
  test("fichier valide, fichier corrompu, fichier trop gros", async ({ page }) => {
    await goto(page, "jouer");
    await page.waitForSelector(".song-card");
    const input = page.locator('input[type="file"]');
    await input.setInputFiles({ name: "mon_air.mid", mimeType: "audio/midi", buffer: tinyMidi() });
    await expect(page.locator("h1.title").last()).toContainText("mon air");
    await page.locator('a:has-text("Morceaux")').click();
    await page.waitForSelector(".song-card");

    await input.setInputFiles({ name: "casse.mid", mimeType: "audio/midi", buffer: Buffer.from("ceci n'est pas du MIDI") });
    await expect(page.locator(".toast.error")).toContainText("pas un fichier MIDI");

    await input.setInputFiles({ name: "gros.mid", mimeType: "audio/midi", buffer: Buffer.alloc(2_100_000, 1) });
    await expect(page.locator(".toast.error").last()).toContainText("trop volumineux");
  });

  test("recharger un morceau importé affiche un message clair et revient à la liste", async ({ page }) => {
    await goto(page, "jouer/import-inexistant");
    await expect(page.locator(".toast.error")).toContainText("plus disponible");
    await expect(page).toHaveURL(/#jouer$/);
    await expect(page.locator(".song-card").first()).toBeVisible();
  });
});

test.describe("micro réel (fichier WAV)", () => {
  // Real-time audio: another busy process on the machine can starve the page, so allow a retry.
  test.describe.configure({ retries: 2 });
  test.describe("ode-96", () => {
    test("tempo 100 % : au moins 2 étoiles et séance enregistrée", async ({ page }) => {
      const errors = trackErrors(page);
      await goto(page, SONG);
      await openOptions(page);
      await page.getByRole("radio", { name: /Tempo/ }).click();
      await page.getByRole("button", { name: "100 %" }).click();
      await start(page);
      await expect(page.locator(".score-line")).toBeVisible({ timeout: 55_000 });
      const r = await recapValues(page);
      expect(r.stars).toBeGreaterThanOrEqual(2);
      expect(r.score).toBeGreaterThanOrEqual(75);
      await expect(page.locator(".results")).toContainText("vitesse 100 %");
      const saved = await page.evaluate(() => Object.values(JSON.parse(Object.values(localStorage)[0] ?? "{}").progress?.songs ?? {}).length);
      expect(saved).toBeGreaterThan(0);
      expect(errors).toEqual([]);
    });

    test("mode attente : la partition avance avec le micro", async ({ page }) => {
      const errors = trackErrors(page);
      await goto(page, SONG);
      await openOptions(page);
      await page.getByRole("radio", { name: /Attente/ }).click();
      await start(page);
      await expect(page.getByRole("button", { name: "Passer la note" })).toBeVisible();
      await expect(page.locator(".hud .left")).not.toHaveText(/Mesure 1 \//, { timeout: 40_000 });
      await page.locator("body").press("Escape");
      expect(errors).toEqual([]);
    });

    test("arrêt précoce : une séance trop courte n'est pas enregistrée", async ({ page }) => {
      await goto(page, SONG);
      await start(page);
      await page.waitForTimeout(9500);
      await page.locator("body").press("Escape");
      await expect(page.getByRole("button", { name: "Démarrer" })).toBeVisible();
      const saved = await page.evaluate(() => JSON.stringify(Object.values(localStorage)));
      expect(saved).not.toContain('"ode-a-la-joie":{"accuracy"');
    });
  });

  test.describe("ode-96-sharp", () => {
    test("40 cents trop haut : intonation nettement moins bonne", async ({ baseURL }) => withMic("ode-96-sharp", baseURL, async page => {
      await goto(page, SONG);
      await openOptions(page);
      await setSection(page, 1, 4);
      await page.getByRole("button", { name: "100 %" }).click();
      await start(page);
      await expect(page.locator(".score-line")).toBeVisible({ timeout: 40_000 });
      const r = await recapValues(page);
      expect(r.stars).toBeLessThanOrEqual(1);
      expect(r.score).toBeLessThan(60);
    }));
  });

  test.describe("silence", () => {
    test("aucun son : 0 étoile", async ({ baseURL }) => withMic("silence", baseURL, async page => {
      await goto(page, SONG);
      await openOptions(page);
      await setSection(page, 1, 2);
      await start(page);
      await expect(page.locator(".score-line")).toBeVisible({ timeout: 40_000 });
      const r = await recapValues(page);
      expect(r.stars).toBe(0);
      expect(r.score).toBe(0);
    }));
  });
});

test.describe("mobile @mobile", () => {
  test("@mobile aucune coupure horizontale, boutons visibles, séance démo", async ({ page }) => {
    test.skip(page.viewportSize().width > 600, "mobile viewport only");
    const errors = trackErrors(page);
    await goto(page, SONG + "?demo");
    await expect(page.getByRole("button", { name: "Démarrer" })).toBeInViewport();
    const noOverflow = await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1);
    expect(noOverflow).toBe(true);
    const box = await page.locator(".stage-box canvas").boundingBox();
    expect(box.width).toBeGreaterThan(250);
    expect(box.width).toBeLessThanOrEqual(page.viewportSize().width);
    await openOptions(page);
    await setSection(page, 1, 2);
    await start(page);
    await expect(page.getByRole("button", { name: "Arrêter" })).toBeVisible();
    const noOverflow2 = await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1);
    expect(noOverflow2).toBe(true);
    await expect(page.locator(".score-line")).toBeVisible({ timeout: 30_000 });
    expect(errors).toEqual([]);
  });
});
