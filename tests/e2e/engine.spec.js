// Play engine end to end: the virtual violinist plays Frère Jacques at 120 % and the
// recap with a percentage appears, with no console error.
import { test, expect } from "@playwright/test";
import { trackErrors, goto } from "./helpers.js";

test("demo run at 120 % speed ends with a recap percentage", async ({ page }) => {
  test.setTimeout(120_000);
  const errors = trackErrors(page);
  await goto(page, "jouer/frere-jacques?demo");
  const slider = page.locator('input[type="range"][aria-label="Vitesse"]');
  await slider.waitFor();
  await slider.evaluate(el => { el.value = "120"; el.dispatchEvent(new Event("input", { bubbles: true })); });
  await expect(page.getByText("120 %").first()).toBeVisible();
  await page.getByRole("button", { name: "Démarrer" }).click();
  const score = page.locator(".score-line");
  await expect(score).toBeVisible({ timeout: 90_000 });
  await expect(score).toContainText(/\d+\s*%/);
  expect(errors).toEqual([]);
});
