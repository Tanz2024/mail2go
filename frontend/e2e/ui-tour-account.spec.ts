import { expect, test, type Locator, type Page } from "@playwright/test";

/**
 * Onboarding tour, account menus and responsive layout on the demo student and staff dashboards.
 * Screenshots go to review-artifacts/ui-*.png for visual review.
 */

const SHOTS = "review-artifacts";
const WIDTHS = [320, 360, 375, 390, 430, 768, 1024, 1280, 1440, 1920];

function guard(page: Page) {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => { if (m.type() === "error" && /hydrat|did not match|Warning:/i.test(m.text())) errors.push(m.text()); });
  return errors;
}
async function fresh(page: Page, path: string, seenTour = false) {
  await page.goto("/");
  await page.evaluate((seen) => { localStorage.clear(); localStorage.setItem("unimail-locale", "en"); if (seen) { localStorage.setItem("mail2go-tour-student", "seen"); localStorage.setItem("mail2go-tour-staff", "seen"); } }, seenTour);
  await page.goto(path);
  await expect(page.locator("h1").first()).toBeVisible();
}
async function inViewport(l: Locator, page: Page) {
  const b = (await l.boundingBox())!; const v = page.viewportSize()!;
  expect(b.x).toBeGreaterThanOrEqual(0); expect(b.y).toBeGreaterThanOrEqual(0);
  expect(b.x + b.width).toBeLessThanOrEqual(v.width + 0.5); expect(b.y + b.height).toBeLessThanOrEqual(v.height + 0.5);
}
const noOverflow = async (page: Page) => expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(1);
const tour = (page: Page) => page.getByRole("dialog", { name: /track your parcels|register parcels|use your pickup qr|need help|process and store|hand over safely/i });
/** Nothing on the page casts a viewport-sized backdrop shadow (the old spotlight). */
const noGiantBackdrop = async (page: Page) => expect(await page.evaluate(() => [...document.querySelectorAll<HTMLElement>("body *")].some((el) => /9999px/.test(getComputedStyle(el).boxShadow)))).toBe(false);
async function openAccount(page: Page, staff: boolean) {
  if (staff) {
    if ((page.viewportSize()!.width) < 1024) await page.getByRole("button", { name: /account and more/i }).click();
    return;
  }
  await page.getByRole("button", { name: /^(profile|account|profil)/i }).first().click();
}

/** The tour never opens by itself: people start it from the account area. */
async function replayTour(page: Page, staff = false) {
  await expect(tour(page)).toHaveCount(0);
  await openAccount(page, staff);
  await page.getByRole("button", { name: /replay tour/i }).click();
  await expect(tour(page)).toBeVisible();
}

test.describe("student", () => {
  test("first visit: no tour until asked for; then a compact card, no spotlight, dashboard stays visible; Escape closes it", async ({ page }) => {
    const errors = guard(page);
    await fresh(page, "/demo/student");
    await page.waitForTimeout(500);
    await replayTour(page);
    const card = tour(page);
    await expect(card).toBeVisible();
    await inViewport(card, page);
    await noGiantBackdrop(page);
    // The parcel heading is not covered by anything.
    const h = page.locator("#parcel-heading");
    const box = (await h.boundingBox())!;
    expect(await page.evaluate(([x, y]) => document.elementFromPoint(x, y)?.closest("#parcel-heading") !== null, [box.x + 10, box.y + box.height / 2])).toBe(true);
    await page.screenshot({ path: `${SHOTS}/ui-student-tour-${page.viewportSize()!.width}.png`, animations: "disabled" });
    await page.keyboard.press("Escape");
    await expect(card).toHaveCount(0);
    await page.reload();
    await expect(page.locator("h1").first()).toBeVisible();
    await page.waitForTimeout(500);
    await expect(card).toHaveCount(0);
    expect(errors).toEqual([]);
  });

  test("account menu: inside the viewport; Escape and outside click close it and focus returns", async ({ page }) => {
    await fresh(page, "/demo/student", true);
    const trigger = page.getByRole("button", { name: /^account$/i });
    await trigger.click();
    const menu = page.getByRole("dialog", { name: /^account$/i });
    await expect(menu).toBeVisible();
    await page.waitForTimeout(400);   // let the phone sheet finish sliding in
    await inViewport(menu, page);
    await page.screenshot({ path: `${SHOTS}/ui-student-account-${page.viewportSize()!.width}.png`, animations: "disabled" });
    await page.keyboard.press("Escape");
    await expect(menu).toHaveCount(0);
    await expect(trigger).toBeFocused();
    await trigger.click();
    await expect(menu).toBeVisible();
    await page.mouse.click(5, page.viewportSize()!.height / 2);
    await expect(menu).toHaveCount(0);
  });

  test("Replay tour from the account menu: menu closes first; Next, Back and close work", async ({ page }) => {
    await fresh(page, "/demo/student", true);
    await page.getByRole("button", { name: /^account$/i }).click();
    await page.getByRole("button", { name: /replay tour/i }).click();
    await expect(page.getByRole("dialog", { name: /^account$/i })).toHaveCount(0);
    await expect(tour(page)).toHaveAccessibleName(/track your parcels/i);
    await expect(page.locator("#quick-tour-title")).toBeFocused();
    await page.getByRole("button", { name: /^next$/i }).click();
    await expect(tour(page)).toHaveAccessibleName(/use your pickup qr/i);
    await inViewport(tour(page), page);
    await page.getByRole("button", { name: /^back$/i }).click();
    await expect(tour(page)).toHaveAccessibleName(/track your parcels/i);
    await page.getByRole("button", { name: /close tour/i }).click();
    await expect(tour(page)).toHaveCount(0);
  });

  test("opening the account menu closes the tour (never both)", async ({ page }) => {
    await fresh(page, "/demo/student");
    await replayTour(page);
    await page.getByRole("button", { name: /^account$/i }).click();
    await expect(tour(page)).toHaveCount(0);
    await expect(page.getByRole("dialog", { name: /^account$/i })).toBeVisible();
  });

  test("pickup QR still opens and fits the screen", async ({ page }) => {
    await fresh(page, "/demo/student", true);
    const show = page.getByRole("button", { name: /show pickup qr/i }).first();
    await show.click();
    const dialog = page.getByRole("dialog").filter({ has: page.locator("svg") }).first();
    await expect(dialog).toBeVisible();
    await inViewport(dialog, page);
    await page.screenshot({ path: `${SHOTS}/ui-student-qr-${page.viewportSize()!.width}.png`, animations: "disabled" });
  });
});

test.describe("staff", () => {
  test("tour points at the real Register link with a light ring and stays on screen; Replay works", async ({ page }) => {
    const errors = guard(page);
    await fresh(page, "/demo/staff");
    await replayTour(page, true);
    await expect(tour(page)).toHaveAccessibleName(/register parcels/i);
    await inViewport(tour(page), page);
    await noGiantBackdrop(page);
    await expect(page.locator("[data-tour-ring]")).toBeVisible();
    await page.screenshot({ path: `${SHOTS}/ui-staff-tour-${page.viewportSize()!.width}.png`, animations: "disabled" });
    await page.getByRole("button", { name: /^next$/i }).click();
    await page.getByRole("button", { name: /^next$/i }).click();
    await expect(tour(page)).toHaveAccessibleName(/hand over safely/i);
    await page.getByRole("link", { name: /start using mail2go/i }).click();
    await expect(page).toHaveURL(/\/demo\/staff\/scan(#scanner)?$/);   // stays inside the demo
    await expect(tour(page)).toHaveCount(0);
    // Replay from the account area.
    await page.goto("/demo/staff");
    await openAccount(page, true);
    await page.getByRole("button", { name: /replay tour/i }).click();
    await expect(tour(page)).toBeVisible();
    await expect(page.getByRole("dialog", { name: /more staff tools/i })).toHaveCount(0);
    expect(errors).toEqual([]);
  });

  test("Register Parcel and Hand Over Parcel navigation still go to the right pages", async ({ page }) => {
    await fresh(page, "/demo/staff", true);
    const nav = page.viewportSize()!.width < 1024 ? page.getByRole("navigation", { name: "Staff tasks" }) : page.getByRole("navigation", { name: "Staff" });
    await nav.locator('[data-tour="register"]').click();
    await expect(page).toHaveURL(/\/demo\/staff\/register$/);
    await nav.locator('[data-tour="scan"]').click();
    await expect(page).toHaveURL(/\/demo\/staff\/scan(#scanner)?$/);
  });
});

test("every width: no horizontal scroll, tour and menus inside the viewport", async ({ page }, info) => {
  test.skip(info.project.name !== "desktop-1440", "one pass covers all widths");
  for (const path of ["/demo/student", "/demo/staff"]) {
    for (const width of WIDTHS) {
      await page.setViewportSize({ width, height: width < 768 ? 800 : 900 });
      await fresh(page, path);
      await noOverflow(page);
      await replayTour(page, path.endsWith("staff"));
      await noOverflow(page);
      await inViewport(tour(page), page);
      await page.screenshot({ path: `${SHOTS}/ui-${path.split("/").pop()}-${width}.png`, animations: "disabled" });
      await page.keyboard.press("Escape");
    }
  }
  // Landscape phone.
  await page.setViewportSize({ width: 844, height: 390 });
  await fresh(page, "/demo/student");
  await replayTour(page);
  await noOverflow(page);
  await inViewport(tour(page), page);
  await page.screenshot({ path: `${SHOTS}/ui-student-landscape-844x390.png`, animations: "disabled" });
});
