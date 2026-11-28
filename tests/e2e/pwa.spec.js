// PWA, shell and security: service worker, offline use, update flow, router robustness, CSP.
import { test, expect } from "@playwright/test";
import { createServer } from "node:http";
import { readFile, readdir, stat } from "node:fs/promises";
import { join, extname, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { fakeMic, trackErrors, goto } from "./helpers.js";

test.use(fakeMic("a4"));   // whole file: the microphone is a WAV file (launch options cannot be set per describe)

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");

/** Resolves once the page is controlled by an active service worker. */
async function swReady(page) {
  await page.evaluate(async () => {
    await navigator.serviceWorker.ready;
    if (!navigator.serviceWorker.controller) await new Promise(r => navigator.serviceWorker.addEventListener("controllerchange", r, { once: true }));
  });
}

/** Records Content-Security-Policy violations (both the DOM event and console messages). */
async function trackCsp(page) {
  const found = [];
  await page.addInitScript(() => {
    window.__csp = [];
    document.addEventListener("securitypolicyviolation", e => window.__csp.push(`${e.violatedDirective} ${e.blockedURI}`));
  });
  page.on("console", m => { if (/Content Security Policy|violates the following/i.test(m.text())) found.push(m.text()); });
  return { found, dom: () => page.evaluate(() => window.__csp || []) };
}

const visibleViews = page => page.locator("#main > .view:not([hidden]):not(#boot)");

test.describe("service worker and offline", () => {
  test("installs, precaches the shell, then the app works fully offline", async ({ page, context }) => {
    const errors = trackErrors(page);
    await goto(page);
    await swReady(page);
    const keys = await page.evaluate(() => caches.keys());
    expect(keys.some(k => k.startsWith("violon-shell-"))).toBe(true);
    // every required file really is in the cache (install is all-or-nothing for those)
    const cached = await page.evaluate(async () => (await (await caches.open((await caches.keys()).find(k => k.startsWith("violon-shell-")))).keys()).length);
    expect(cached).toBeGreaterThan(40);

    await context.setOffline(true);
    await page.reload();
    await expect(page.locator("h1").first()).toBeVisible();
    await page.getByRole("link", { name: "Accordeur" }).first().click();
    await expect(page).toHaveURL(/#accordeur$/);
    await expect(page.getByRole("button", { name: "Démarrer" })).toBeVisible();
    await page.getByRole("link", { name: "Jouer" }).first().click();
    await expect(page).toHaveURL(/#jouer$/);
    await expect(visibleViews(page)).toHaveCount(1);
    // data + MIDI + renderer all come from the cache
    await page.goto("index.html#jouer/ode-a-la-joie?demo");
    await expect(page.locator("canvas").first()).toBeVisible({ timeout: 15_000 });
    // an uncached script request fails properly instead of returning index.html
    const status = await page.evaluate(() => fetch("js/does-not-exist.js").then(r => r.status, () => "network-error"));
    expect(status).toBe("network-error");
    await context.setOffline(false);
    expect(errors.filter(e => !/Failed to load resource|net::ERR/.test(e))).toEqual([]);
  });

  test("PDF cache: bounded, range requests, cleared by message", async ({ page }) => {
    await goto(page);
    await swReady(page);
    // the 62 smallest PDFs, so the test stays quick
    const files = await readdir(join(ROOT, "Partitions"));
    const sized = await Promise.all(files.filter(f => f.endsWith(".pdf")).map(async f => [f, (await stat(join(ROOT, "Partitions", f))).size]));
    const small = sized.sort((a, b) => a[1] - b[1]).slice(0, 62).map(x => x[0]);
    expect(small.length).toBe(62);
    const info = await page.evaluate(async list => {
      for (const f of list) await (await fetch("Partitions/" + encodeURIComponent(f))).arrayBuffer();
      await new Promise(r => setTimeout(r, 500));
      return window.__violon.ctx.sw.pdfCacheInfo();
    }, small);
    expect(info.max).toBe(60);
    expect(info.count).toBe(60);
    // a cached file answers Range requests with a real 206
    const last = small[61];
    const range = await page.evaluate(async f => {
      const r = await fetch("Partitions/" + encodeURIComponent(f), { headers: { Range: "bytes=0-9" } });
      return { status: r.status, len: (await r.arrayBuffer()).byteLength, cr: r.headers.get("content-range") };
    }, last);
    expect(range.status).toBe(206);
    expect(range.len).toBe(10);
    expect(range.cr).toMatch(/^bytes 0-9\//);
    const removed = await page.evaluate(() => window.__violon.ctx.sw.clearPdfCache());
    expect(removed).toBeGreaterThan(0);
    expect((await page.evaluate(() => window.__violon.ctx.sw.pdfCacheInfo())).count).toBe(0);
  });
});

// ---------------------------------------------------------------- update flow (own server)

const MIME = { ".html": "text/html", ".js": "text/javascript", ".json": "application/json", ".css": "text/css", ".png": "image/png", ".svg": "image/svg+xml", ".webmanifest": "application/manifest+json", ".mid": "audio/midi", ".pdf": "application/pdf" };

test("a new deployed version triggers the update prompt, then reloads onto it", async ({ page }) => {
  let version = "1.0.0";
  const server = createServer(async (req, res) => {
    try {
      const path = decodeURIComponent(new URL(req.url, "http://x").pathname);
      let file = join(ROOT, path === "/" ? "index.html" : path);
      if (!file.startsWith(ROOT)) throw new Error("outside");
      let body = await readFile(file);
      if (path === "/sw.js") body = Buffer.from(body.toString().replace(/const VERSION = "[^"]+"/, `const VERSION = "${version}"`));
      res.writeHead(200, { "content-type": MIME[extname(file)] || "application/octet-stream", "cache-control": "no-store" });
      res.end(body);
    } catch { res.writeHead(404).end("not found"); }
  });
  await new Promise(r => server.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${server.address().port}/`;
  try {
    await page.goto(base + "index.html");
    await swReady(page);
    expect(await page.evaluate(() => caches.keys())).toContain("violon-shell-1.0.0");
    await expect(page.locator("#update-bar")).toHaveCount(0);

    version = "9.9.9";                                            // "deploy"
    const waiting = await page.evaluate(() => window.__violon.ctx.sw.checkForUpdate());
    expect(waiting).toBe(true);
    await expect(page.locator("#update-bar")).toBeVisible();
    // the old version keeps serving until the user agrees
    expect(await page.evaluate(() => caches.keys())).toContain("violon-shell-1.0.0");

    await Promise.all([page.waitForEvent("load"), page.getByRole("button", { name: "Recharger" }).click()]);
    await swReady(page);
    await expect.poll(() => page.evaluate(() => caches.keys())).toEqual(["violon-shell-9.9.9"]);
    await expect(page.locator("#update-bar")).toHaveCount(0);
  } finally {
    await new Promise(r => server.close(r));
  }
});

// ---------------------------------------------------------------- router robustness

test.describe("router", () => {
  test.use({ serviceWorkers: "block" });

  test("malformed and unknown hashes never blank the app", async ({ page }) => {
    const errors = trackErrors(page);
    await goto(page, "%E0%A4");
    await expect(page.locator("h1").first()).toBeVisible();
    await expect(visibleViews(page)).toHaveCount(1);
    await page.goto("index.html#jouer/%E0%A4%A?x=%zz");
    await expect(visibleViews(page)).toHaveCount(1);
    await page.goto("index.html#n-importe-quoi/x");
    await expect(page.locator("h1").first()).toBeVisible();
    await expect(page).toHaveURL(/#accueil$/);
    expect(errors).toEqual([]);
  });

  test("clicking through routes rapidly always ends on exactly one working screen", async ({ page }) => {
    const errors = trackErrors(page);
    // slow lazy imports make navigation races likely
    await page.route(/\/js\/features\/(train|play|repertoire|progress|tuner)\.js/, async r => { await new Promise(x => setTimeout(x, 300)); r.continue(); });
    await goto(page);
    const order = ["Accordeur", "Entraînement", "Jouer", "Répertoire", "Progrès", "Jouer", "Accordeur", "Entraînement"];
    for (const name of order) await page.locator("#menu a", { hasText: name }).click({ noWaitAfter: true });
    await expect(page).toHaveURL(/#entrainement$/);
    await expect(visibleViews(page)).toHaveCount(1);
    await expect(visibleViews(page).first()).toHaveId("view-entrainement");
    await expect(visibleViews(page).first()).not.toContainText("Chargement…");
    await expect(visibleViews(page).first().locator("> *").first()).toBeVisible();
    // visiting every screen again still works (no half-built entries)
    for (const name of ["Jouer", "Accordeur", "Progrès", "Entraînement"]) {
      await page.locator("#menu a", { hasText: name }).click();
      await expect(visibleViews(page)).toHaveCount(1);
      await expect(visibleViews(page).first()).not.toBeEmpty();
    }
    // back to back hash changes, no waiting at all
    await page.evaluate(() => { for (const h of ["jouer", "accueil", "progres", "accordeur", "repertoire", "jouer"]) location.hash = "#" + h; });
    await expect(page).toHaveURL(/#jouer$/);
    await expect(visibleViews(page)).toHaveCount(1);
    await expect(visibleViews(page).first()).toHaveId("view-jouer");
    expect(errors).toEqual([]);
  });

  test("a failed lazy import shows a friendly retry screen and recovers", async ({ page }) => {
    let fail = true;
    await page.route(/\/js\/features\/progress\.js/, r => (fail ? r.abort() : r.continue()));
    await goto(page);
    await page.locator("#menu a", { hasText: "Progrès" }).click();
    await expect(page.getByRole("alert")).toContainText("Impossible de charger");
    fail = false;
    await page.getByRole("button", { name: "Réessayer" }).click();
    await expect(page.getByRole("alert")).toHaveCount(0);
    await expect(visibleViews(page).first()).toHaveId("view-progres");
    await expect(visibleViews(page).first()).not.toContainText("Chargement…");
    await expect(visibleViews(page).first().locator("> *").first()).toBeVisible();
  });

  test("a screen whose mount throws shows the error boundary, and can be retried", async ({ page }) => {
    await goto(page, "accordeur");
    await expect(page.getByRole("button", { name: "Démarrer" })).toBeVisible();
    await page.evaluate(() => { window.__violon.boom = true; });
    // break the next fresh mount of "progres" by making its module throw on create
    await page.route(/\/js\/features\/progress\.js/, r => r.fulfill({ contentType: "text/javascript", body: 'export function create(){ return { mount(){ if (!window.__fixed) throw new Error("boom"); document.querySelector("#view-progres").append(Object.assign(document.createElement("h1"),{textContent:"Progrès OK"})); } }; }' }));
    await page.locator("#menu a", { hasText: "Progrès" }).click();
    await expect(page.getByRole("alert")).toContainText("problème");
    await page.evaluate(() => { window.__fixed = true; });
    await page.getByRole("button", { name: "Réessayer" }).click();
    await expect(page.getByRole("heading", { name: "Progrès OK" })).toBeVisible();
  });

  test("focus moves into the new screen and the skip link keeps the route", async ({ page }) => {
    await goto(page);
    await page.locator("#menu a", { hasText: "Accordeur" }).click();
    await expect(page.getByRole("button", { name: "Démarrer" })).toBeVisible();
    const focusInMain = await page.evaluate(() => !!document.activeElement.closest("#main"));
    expect(focusInMain).toBe(true);
    await page.locator(".skip").focus();
    await page.keyboard.press("Enter");
    await expect(page).toHaveURL(/#accordeur$/);
    expect(await page.evaluate(() => document.activeElement.id)).toBe("main");
  });
});

test.describe("microphone is released when the tab stays hidden", () => {
  test.use({ serviceWorkers: "block" });
  test("unmounts after 20 s hidden and re-mounts on return", async ({ page }) => {
    await page.clock.install();
    await goto(page, "accordeur");
    await page.getByRole("button", { name: "Démarrer" }).click();
    await expect.poll(() => page.evaluate(() => window.__violon.ctx.mic.live)).toBe(true);
    const setHidden = hidden => page.evaluate(h => {
      Object.defineProperty(document, "hidden", { configurable: true, get: () => h });
      document.dispatchEvent(new Event("visibilitychange"));
    }, hidden);
    await setHidden(true);
    await page.clock.fastForward(21_000);
    await expect.poll(() => page.evaluate(() => window.__violon.ctx.mic.live)).toBe(false);
    await setHidden(false);
    await expect(visibleViews(page)).toHaveCount(1);
    await expect(page.getByRole("button", { name: "Démarrer" })).toBeVisible();
  });
});

// ---------------------------------------------------------------- CSP

test("no Content-Security-Policy violation anywhere in the app", async ({ page }) => {
  const errors = trackErrors(page);
  const csp = await trackCsp(page);
  await goto(page);
  for (const name of ["Accordeur", "Entraînement", "Jouer", "Répertoire", "Progrès"]) {
    await page.locator("#menu a", { hasText: name }).click();
    await expect(visibleViews(page)).toHaveCount(1);
  }
  await page.goto("index.html#jouer/ode-a-la-joie?demo");
  await expect(page.locator("canvas").first()).toBeVisible({ timeout: 15_000 });
  await page.getByRole("button", { name: /Réglages/ }).click();
  await expect(page.getByRole("dialog")).toBeVisible();
  expect(await csp.dom()).toEqual([]);
  expect(csp.found).toEqual([]);
  expect(errors).toEqual([]);
});

// ---------------------------------------------------------------- legacy URLs, 404, boot guard

test.describe("entry points", () => {
  test.use({ serviceWorkers: "block" });

  test("accordeur.html and gammes.html redirect to the app", async ({ page }) => {
    await page.goto("accordeur.html");
    await expect(page).toHaveURL(/index\.html#accordeur$/);
    await expect(page.getByRole("button", { name: "Démarrer" })).toBeVisible();
    await page.goto("gammes.html");
    await expect(page).toHaveURL(/index\.html#entrainement\/gammes$/);
    await expect(visibleViews(page)).toHaveCount(1);
  });

  test("404.html is a friendly page", async ({ page }) => {
    await page.goto("404.html");
    await expect(page.getByRole("heading", { name: "Page introuvable" })).toBeVisible();
    await expect(page.getByRole("link", { name: "Retour à l'accueil" })).toBeVisible();
  });

  test("opened from file:// it explains what to do", async ({ page }) => {
    await page.goto(pathToFileURL(join(ROOT, "index.html")).href);
    await expect(page.locator("#boot")).toContainText("serveur web");
  });

  test("if app.js never loads, the loading screen turns into a message with a reload button", async ({ page }) => {
    await page.route(/\/js\/app\.js/, r => r.abort());
    await page.clock.install();
    await goto(page);
    await expect(page.locator("#boot")).toContainText("Chargement");
    await page.clock.fastForward(11_000);
    await expect(page.locator("#boot")).toContainText("prend du temps");
    await expect(page.getByRole("button", { name: "Recharger" })).toBeVisible();
  });
});

// ---------------------------------------------------------------- store screenshots (opt-in)

test("generate manifest screenshots @screenshots", async ({ browser }) => {
  test.skip(!process.env.SCREENSHOTS, "set SCREENSHOTS=1 to regenerate icons/screenshot-*.png");
  const shot = async (viewport, hash, file, opts = {}) => {
    const ctx = await browser.newContext({ viewport, serviceWorkers: "block", ...opts });
    const p = await ctx.newPage();
    await p.goto("index.html#" + hash);
    await p.waitForTimeout(1500);
    await p.screenshot({ path: join(ROOT, "icons", file) });
    await ctx.close();
  };
  await shot({ width: 1280, height: 800 }, "accueil", "screenshot-wide.png", { baseURL: test.info().project.use.baseURL });
  await shot({ width: 390, height: 844 }, "accordeur", "screenshot-narrow.png", { baseURL: test.info().project.use.baseURL });
});
