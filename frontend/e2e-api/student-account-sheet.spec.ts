import { expect, test, type Page } from "@playwright/test";
import { join } from "node:path";

/**
 * Student account sheet: on phones it must be a bottom sheet anchored to the
 * viewport (portalled out of the blurred header), lock dashboard scrolling and
 * restore it on close. Desktop keeps the dropdown under the avatar.
 */

const SHOTS = join(__dirname, "..", "..", "docs", "screenshots", "account-sheet");
const PHONES: [number, number][] = [[320, 569], [360, 640], [390, 843], [430, 930], [480, 853]];

async function openDashboard(page: Page, route: "demo" | "student") {
  if (route === "demo") await page.goto("/demo/student");
  else {
    await page.goto("/student/login?next=/student");
    await page.fill("#email", "2023456789@student.campus.example");
    await page.fill("#password", "unimail-demo");
    await page.click("button[type=submit]");
    await page.waitForURL((u) => u.pathname === "/student");
  }
  // Hydrated and showing parcels.
  await expect(page.getByRole("heading", { name: "Your parcels" })).toBeVisible();
  await expect(page.locator("main li").first()).toBeVisible();
}

const avatar = (page: Page) => page.getByRole("button", { name: "Account" }).first();
// By role (its name changes with the language).
const sheet = (page: Page) => page.getByRole("dialog");

async function checkSheet(page: Page, w: number, h: number, tag: string) {
  await page.evaluate(() => {
    document.documentElement.style.scrollBehavior = "auto";
    window.scrollTo(0, Math.floor((document.documentElement.scrollHeight - innerHeight) / 2));
  });
  const scrolled = await page.evaluate(() => scrollY);
  await page.screenshot({ path: join(SHOTS, `${tag}-${w}-closed.png`) });
  await expect(page.getByRole("button", { name: "Sign out" })).toHaveCount(0);

  // A plain pointer click where the sticky header shows the avatar. Locator.click() first runs
  // scrollIntoView, which moves the page behind a sticky element and hides what this test measures.
  const at = (await avatar(page).boundingBox())!;
  await page.mouse.click(at.x + at.width / 2, at.y + at.height / 2);
  // Wait for the ~220ms slide-in to settle before measuring.
  await expect.poll(async () => {
    const b = (await sheet(page).boundingBox())!;
    return Math.round(b.y + b.height);
  }).toBe(h);
  const box = (await sheet(page).boundingBox())!;
  expect(box.x).toBeGreaterThanOrEqual(0);
  // Full width on phones; from 480px a centred 440px sheet. Never a narrow strip.
  const expected = w >= 480 ? 440 : w;
  expect(Math.round(box.width)).toBe(expected);
  expect(Math.abs(box.x - (w - expected) / 2)).toBeLessThanOrEqual(1);
  expect(Math.round(box.y + box.height)).toBe(h); // flush with the bottom of the viewport
  expect(box.y).toBeGreaterThan(0); // heading not pushed off the top
  expect(box.height).toBeLessThanOrEqual(h * 0.85 + 1);
  await expect(sheet(page).getByRole("heading", { name: "Account" }).or(sheet(page).getByText("Account", { exact: true })).first()).toBeInViewport();
  await expect(sheet(page).getByRole("button", { name: "Close" })).toBeInViewport();
  await expect(sheet(page).getByRole("button", { name: "Sign out" })).toBeInViewport();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true);
  await page.screenshot({ path: join(SHOTS, `${tag}-${w}-open.png`) });

  // Dashboard can't scroll underneath.
  await page.mouse.wheel(0, 600);
  await page.waitForTimeout(150);
  expect(await page.evaluate(() => document.body.style.position)).toBe("fixed");

  // Backdrop closes; focus returns; scroll restored; Sign out gone.
  await page.mouse.click(w / 2, 10);
  await expect(sheet(page)).toHaveCount(0);
  await expect(avatar(page)).toBeFocused();
  expect(Math.abs((await page.evaluate(() => scrollY)) - scrolled)).toBeLessThanOrEqual(1);
  await expect(page.getByRole("button", { name: "Sign out" })).toHaveCount(0);
}

for (const route of ["demo", "student"] as const) {
  test.describe(`/${route === "demo" ? "demo/student" : "student"}`, () => {
    for (const [w, h] of PHONES) {
      test(`${w}×${h} bottom sheet`, async ({ browser }) => {
        const context = await browser.newContext({ viewport: { width: w, height: h }, hasTouch: true, isMobile: true });
        const page = await context.newPage();
        await openDashboard(page, route);
        await checkSheet(page, w, h, route);
        await context.close();
      });
    }

    test("Escape and Close dismiss; language switch works", async ({ browser }) => {
      const context = await browser.newContext({ viewport: { width: 390, height: 843 }, hasTouch: true, isMobile: true });
      const page = await context.newPage();
      await openDashboard(page, route);
      await avatar(page).click();
      await page.keyboard.press("Escape");
      await expect(sheet(page)).toHaveCount(0);
      await expect(avatar(page)).toBeFocused();

      await avatar(page).click();
      await sheet(page).getByRole("button", { name: "BM" }).click();
      await expect(page.getByRole("heading", { name: "Bungkusan anda", exact: true })).toBeVisible();
      await expect(sheet(page)).toBeVisible(); // stays open while switching
      await sheet(page).getByRole("button", { name: "EN" }).click();
      await sheet(page).getByRole("button", { name: "Close" }).click();
      await expect(sheet(page)).toHaveCount(0);
      await context.close();
    });

    test("desktop keeps the dropdown under the avatar", async ({ page }) => {
      await page.setViewportSize({ width: 1440, height: 900 });
      await openDashboard(page, route);
      await avatar(page).click();
      const a = (await avatar(page).boundingBox())!;
      const d = (await sheet(page).boundingBox())!;
      expect(d.y).toBeGreaterThan(a.y + a.height - 1);
      expect(d.width).toBeLessThan(400);
      expect(Math.abs(d.x + d.width - (a.x + a.width))).toBeLessThan(2);
      await page.screenshot({ path: join(SHOTS, `${route}-1440-open.png`) });
      await page.keyboard.press("Escape");
      await expect(sheet(page)).toHaveCount(0);
    });
  });
}

test("long names and emails wrap inside the sheet", async ({ browser }) => {
  const context = await browser.newContext({ viewport: { width: 320, height: 569 }, hasTouch: true, isMobile: true });
  const page = await context.newPage();
  await page.goto("/demo/student");
  await expect(page.getByRole("heading", { name: "Your parcels" })).toBeVisible();
  await page.evaluate(() => {
    const raw = JSON.parse(localStorage.getItem("unimail-demo-v1")!);
    const s = raw.state.data.students.find((x: { id: string }) => x.id === "stu-aina");
    s.name = "Nur Aina Sofea Qistina Humaira binti Mohd Kamarulzaman Al-Haj Abdullah";
    s.email = "nur.aina.sofea.qistina.humaira.kamarulzaman.2023456789@student.campus.example";
    localStorage.setItem("unimail-demo-v1", JSON.stringify(raw));
  });
  await page.reload();
  await avatar(page).click();
  await expect(sheet(page).getByText(/Kamarulzaman Al-Haj Abdullah/)).toBeVisible();
  const box = (await sheet(page).boundingBox())!;
  expect(Math.round(box.width)).toBe(320);
  expect(await sheet(page).evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true);
  await expect(sheet(page).getByRole("button", { name: "Sign out" })).toBeVisible();
  await context.close();
});
