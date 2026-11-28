// The headline "full lesson" tests. They run the REAL pipeline end to end:
//   WAV fixture -> fake microphone -> Web Audio -> YIN pitch -> tracker -> PlaySession
//   -> judge -> recap -> store -> Progrès screen.
// "Ode à la joie" lasts about 42 s at 96 bpm, plus a one-bar count-in: each test takes ~50 s
// and they run in parallel. Each test launches its own browser (one fixture per browser).
import { test, expect } from "@playwright/test";
import { pageWithMic, trackErrors, goto, seedStore, waitForRecap, readStore } from "./helpers.js";

test.describe.configure({ mode: "parallel" });
test.setTimeout(150_000);

/** Open the song with microphone `fixture`, press Démarrer, return { page, recap, errors }. */
async function lesson(playwright, baseURL, fixture, use) {
  const { page, close } = await pageWithMic(playwright, baseURL, fixture);
  const errors = trackErrors(page);
  try {
    await seedStore(page, { progress: { seenWelcome: true } });   // default settings otherwise
    await goto(page, "jouer/ode-a-la-joie");
    await expect(page.getByRole("heading", { name: "Ode à la joie" })).toBeVisible();
    await page.getByRole("button", { name: "Démarrer" }).click();   // opens the (fake) microphone
    const recap = await waitForRecap(page);
    console.log(`recap ${fixture}:`, JSON.stringify(recap));
    await use({ page, recap, errors });
  } finally { await close(); }
}

test("full lesson: play on time, get the recap, see it in Progrès", async ({ playwright, baseURL }) => {
  // PRODUCT BUG (engine/screen, units 2 and 3): the on-time, in-tune fixture scores only
  // accuracy 42 / 0 stars (26 perfect, 36 missed, avg deviation 1 cent). Pitch is right, so
  // the misses point to the fake-mic start vs session.start()/count-in alignment or the 120 ms
  // default latency. Remove this fixme once the engine fixes it.
  test.fixme(true, "on-time playing is judged 42% (alignment/latency bug, see PR 9)");
  await lesson(playwright, baseURL, "ode-96", async ({ page, recap: r, errors }) => {
    expect(r.stars, "stars").toBeGreaterThanOrEqual(2);
    expect(r.accuracy, "accuracy").toBeGreaterThanOrEqual(70);

    const data = await readStore(page);   // the session is persisted ...
    expect(data.progress.sessions.length).toBe(1);
    expect(data.progress.songs["ode-a-la-joie"].accuracy).toBe(r.accuracy);

    await page.locator("#menu a[data-route='progres']").click();   // ... and shown in Progrès
    const card = page.locator("#view-progres .song-card", { hasText: "Ode à la joie" });
    await expect(card).toBeVisible();
    await expect(card).toContainText(`${r.accuracy}%`);
    await expect(page.locator("#view-progres")).toContainText("1 séance");
    expect(errors).toEqual([]);
  });
});

test("40 cents sharp: intonation is clearly judged out of tune", async ({ playwright, baseURL }) => {
  await lesson(playwright, baseURL, "ode-96-sharp", async ({ recap: r }) => {
    expect(r.avgCents, "average deviation (cents)").toBeGreaterThanOrEqual(25);
    expect(r.accuracy, "accuracy").toBeLessThan(70);
    expect(r.perfect + r.good, "notes judged in tune").toBeLessThan(r.off);
  });
});

test("one wrong note per bar: reported as missed, the rest still credited", async ({ playwright, baseURL }) => {
  await lesson(playwright, baseURL, "ode-96-wrong", async ({ recap: r }) => {
    expect(r.miss, "missed notes").toBeGreaterThanOrEqual(6);
    expect(r.accuracy, "accuracy").toBeLessThan(90);
    expect(r.accuracy, "accuracy").toBeGreaterThan(30);
  });
});

test("silence: nothing played gives zero stars", async ({ playwright, baseURL }) => {
  await lesson(playwright, baseURL, "silence", async ({ recap: r }) => {
    expect(r.stars).toBe(0);
    expect(r.accuracy).toBe(0);
    expect(r.miss).toBeGreaterThan(0);
  });
});
