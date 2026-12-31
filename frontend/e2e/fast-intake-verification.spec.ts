import { expect, test } from "@playwright/test";

const median = (values: number[]) => values.slice().sort((a, b) => a - b)[Math.floor(values.length / 2)];
const percentile = (values: number[], p: number) => values.slice().sort((a, b) => a - b)[Math.ceil(values.length * p) - 1];

async function openRegister(page: import("@playwright/test").Page) {
  await page.goto("/demo/staff/register");
  await expect(page.getByRole("heading", { name: "Add parcel" })).toBeVisible();
}

test("fast intake browser benchmark and match-state screenshots", async ({ page }) => {
  test.setTimeout(180_000);
  await page.goto("/");
  await page.evaluate(() => { localStorage.clear(); localStorage.setItem("unimail-locale", "en"); });
  await openRegister(page);

  const verified = page.getByRole("textbox", { name: "Name on label" });
  const identifier = page.getByRole("textbox", { name: "ID on label (optional)" });
  const tracking = page.getByRole("textbox", { name: "Tracking number" });
  const courier = page.getByRole("combobox", { name: "Courier" });
  const timings: number[] = [];
  for (let i = 0; i < 100; i++) {
    const started = performance.now();
    await tracking.fill(`BENCH${String(i).padStart(8, "0")}`);
    await courier.selectOption("Pos Laju");
    await verified.fill("Nur Aina Sofea binti Azman");
    await identifier.fill("2023456789");
    await expect(page.locator('[data-match="verified"]')).toBeVisible();
    await page.getByRole("button", { name: "Register & Notify" }).click();
    await expect(page.getByRole("textbox", { name: "Tracking number" })).toHaveValue("");
    timings.push(performance.now() - started);
  }
  const output = { parcels: 100, medianMs: median(timings), p95Ms: percentile(timings, 0.95), minMs: Math.min(...timings), maxMs: Math.max(...timings), interaction: "fill tracking + select courier + fill name/id + click register; camera not included" };
  console.log(`FAST_INTAKE_BROWSER_BENCHMARK ${JSON.stringify(output)}`);
  expect(timings).toHaveLength(100);

  await openRegister(page);
  await tracking.fill("SCREENVERIFIED0001"); await courier.selectOption("Pos Laju"); await verified.fill("Nur Aina Sofea binti Azman"); await identifier.fill("2023456789");
  await expect(page.locator('[data-match="verified"]')).toBeVisible();
  await page.screenshot({ path: "docs/screenshots/local/verified-match.png", fullPage: true });
  await identifier.fill(""); await verified.fill("Nur Aina Sofea binti Azman");
  await expect(page.locator('[data-match="likely"]')).toBeVisible();
  await page.screenshot({ path: "docs/screenshots/local/likely-match.png", fullPage: true });
  await identifier.fill("99999999");
  await expect(page.locator('[data-match="unknown"]')).toBeVisible();
  await page.screenshot({ path: "docs/screenshots/local/unmatched.png", fullPage: true });
  await verified.fill("Nur Aina Sofea binti Azman"); await identifier.fill("2022123456");
  await expect(page.locator('[data-match="conflict"]')).toBeVisible();
  await page.screenshot({ path: "docs/screenshots/local/conflict.png", fullPage: true });
  await page.screenshot({ path: "docs/screenshots/local/scan-next.png", fullPage: true });
});
