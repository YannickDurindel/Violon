// Real-notation renderer: renders several songs on the standalone harness, checks the canvas is
// really painted (not blank), that nothing logs an error, and that drawing is fast.
import { test, expect } from "@playwright/test";
import { trackErrors } from "./helpers.js";
import { mkdirSync } from "node:fs";

const OUT = process.env.STAFF_SHOTS || "test-results/staff";
mkdirSync(OUT, { recursive: true });

const HARNESS = "tests/e2e/fixtures-static/staff-harness.html";

// a 3/4 piece with eighths, dotted rhythms, rests and a tie across the barline
const WALTZ = {
  id: "waltz", title: "Valse", bpm: 100, beatsPerBar: 3, key: { fifths: -1 },
  notes: [
    { midi: 74, start: 0, dur: 1 }, { midi: 77, start: 1, dur: 0.5 }, { midi: 76, start: 1.5, dur: 0.5 }, { midi: 74, start: 2, dur: 1 },
    { midi: 72, start: 3, dur: 0.5 }, { midi: 70, start: 3.5, dur: 0.5 }, { midi: 69, start: 4, dur: 0.5 }, { midi: 67, start: 4.5, dur: 1.5 },
    { midi: 65, start: 7, dur: 1.5 }, { midi: 67, start: 8.5, dur: 0.25 }, { midi: 69, start: 8.75, dur: 0.25 }, { midi: 70, start: 9, dur: 1 },
    { midi: 72, start: 10, dur: 2 }, { midi: 72, start: 13, dur: 4 }, { midi: 62, start: 17.5, dur: 0.5 },
  ],
  totalBeats: 21,
};

const SONGS = [
  ["ode-a-la-joie", 6.5, "ode"],
  [WALTZ, 4.2, "waltz"],
  ["martini-gavotte", 11.5, "gavotte"],
  ["red-apple-rag", 9.3, "rag"],
  ["ave-maria-gounod", 3, "ave"],
];

async function open(page) {
  await page.goto(HARNESS);
  await page.waitForFunction(() => window.ready === true);
}

/** Count painted (non-background) pixels of the canvas. */
const painted = page => page.evaluate(() => {
  const c = document.getElementById("c"), d = c.getContext("2d").getImageData(0, 0, c.width, c.height).data;
  let n = 0;
  for (let i = 0; i < d.length; i += 4) if (Math.abs(d[i] - 0x17) + Math.abs(d[i + 1] - 0x11) + Math.abs(d[i + 2] - 0x0d) > 40) n++;
  return n;
});

for (const [size, label] of [[{ width: 1280, height: 800 }, "desktop"], [{ width: 390, height: 844 }, "phone"]]) {
  test.describe(label, () => {
    test.use({ viewport: size });
    for (const [song, pos, name] of SONGS) {
      test(`${name} is engraved and painted`, async ({ page }) => {
        const errors = trackErrors(page);
        await open(page);
        const statuses = { 2: "perfect", 3: "good", 4: "off", 5: "miss" };
        const info = await page.evaluate(([s, p, st]) => window.draw(s, p, st, { showFingers: true, showNames: false }), [song, pos, statuses]);
        expect(info.bars).toBeGreaterThan(2);
        expect(await painted(page)).toBeGreaterThan(1500);
        await page.screenshot({ path: `${OUT}/${name}-${label}.png` });
        expect(errors).toEqual([]);
      });
    }
  });
}

test("live pitch marker, finger numbers, note names and wait-mode ring draw without errors", async ({ page }) => {
  const errors = trackErrors(page);
  await open(page);
  await page.evaluate(() => window.draw("ode-a-la-joie", 2.3, { 0: "perfect", 1: "good" }, {
    showFingers: true, showNames: true, mode: "wait", waiting: true, activeIndex: 2, now: 1.2,
    trail: [{ t: 1.0, b: 2.0, midi: 66, cls: "good" }, { t: 1.1, b: 2.2, midi: 66.4, cls: "near" }, { t: 1.2, b: 2.3, midi: 66.7, cls: "near" }],
  }));
  expect(await painted(page)).toBeGreaterThan(1500);
  await page.screenshot({ path: `${OUT}/ode-overlays.png` });
  expect(errors).toEqual([]);
});

test("scrolling moves the notes (two positions give different pictures)", async ({ page }) => {
  await open(page);
  const grab = async pos => { await page.evaluate(p => window.draw("ode-a-la-joie", p), pos); return page.evaluate(() => document.getElementById("c").toDataURL()); };
  const a = await grab(1), b = await grab(1.5);
  expect(a).not.toEqual(b);
});

test("perf: 300 frames average under 3 ms", async ({ page }) => {
  await open(page);
  const ms = await page.evaluate(() => window.bench("martini-gavotte", 300));
  console.log(`staff draw: ${ms.toFixed(2)} ms/frame`);
  expect(ms).toBeLessThan(3);
});
