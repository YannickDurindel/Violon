import { test, expect } from "@playwright/test";
import { trackErrors, goto } from "./helpers.js";

// Seed `violon.data` with practice on the last three days (today, yesterday, 2 days ago).
function seed(page) {
  return page.addInitScript(() => {
    if (localStorage.getItem("violon.data")) return;
    const at = back => { const d = new Date(); d.setDate(d.getDate() - back); d.setHours(10, 0, 0, 0); return d.getTime(); };
    const sessions = [
      { ts: at(2), kind: "scales", durationSec: 600, accuracy: 70, notes: 20 },
      { ts: at(1), kind: "exercises", durationSec: 1200, accuracy: 82, notes: 30 },
      { ts: at(0), kind: "play", songId: "ode-a-la-joie", mode: "tempo", durationSec: 1800, accuracy: 91, stars: 3, notes: 40 },
      { ts: at(0) + 1000, kind: "play", songId: "gone-from-catalogue", mode: "wait", durationSec: 60, accuracy: 100, notes: 10 },
    ];
    localStorage.setItem("violon.data", JSON.stringify({ v: 2, settings: {}, progress: {
      sessions,
      songs: {
        "ode-a-la-joie": { accuracy: 91, stars: 3, speed: 1, ts: at(0), plays: 2 },
        "gone-from-catalogue": { accuracy: 80, stars: 2, speed: 1, ts: at(0) + 1000, plays: 1 },
      },
      favorites: [], seenWelcome: true,
      totals: { seconds: 3600 + 36000, sessions: 4 + 60 },
    } }));
  });
}

test("progress shows streak, week minutes, best scores and recent sessions", async ({ page }) => {
  const errors = trackErrors(page);
  await seed(page);
  await goto(page, "progres");
  const stats = page.locator(".stat-row .stat");
  await expect(stats.nth(0)).toContainText("3");                    // streak
  await expect(stats.nth(0)).toContainText("jours d'affilée");
  await expect(stats.nth(1)).toContainText("61");                   // 10 + 20 + 30 + 1 minutes this week
  await expect(stats.nth(2)).toContainText("5");                    // 3 + 2 stars
  await expect(page.locator(".footer")).toContainText("660 min au total");   // running totals, not just kept sessions
  await expect(page.locator(".footer")).toContainText("64 séances");
  // best scores: the catalogue song is listed with a link, the vanished one is not linked to "introuvable"
  await expect(page.locator(".song-card")).toHaveCount(1);
  await expect(page.locator(".song-card")).toContainText("91%");
  await expect(page.locator(".song-card")).toHaveAttribute("href", "#jouer/ode-a-la-joie");
  // accessible chart
  await expect(page.locator(".week")).toHaveAttribute("aria-label", /minutes/);
  // recent sessions, newest first, with scales/exercises and wait-mode entries
  const recent = page.locator('[data-testid="recent"] li');
  await expect(recent).toHaveCount(4);
  await expect(recent.first()).toContainText("Morceau importé");
  await expect(recent.first()).toContainText("Attente");
  await expect(recent.first()).toContainText("100 %");
  await expect(recent.nth(2)).toContainText("Exercices");
  await expect(recent.nth(3)).toContainText("Gammes");
  expect(errors).toEqual([]);
});

test("progress empty state invites a first session", async ({ page }) => {
  await goto(page, "progres");
  await expect(page.locator(".empty").first()).toContainText("Votre progression apparaîtra");
  await expect(page.getByRole("link", { name: "Commencer une séance" })).toBeVisible();
});

test("@mobile progress renders on a phone", async ({ page }) => {
  await seed(page);
  await goto(page, "progres");
  await expect(page.locator(".week")).toBeVisible();
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow).toBeLessThanOrEqual(0);
});
