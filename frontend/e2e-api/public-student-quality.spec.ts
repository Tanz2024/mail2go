import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";

/** Public, sign-in and student pages: accessibility, reflow at every agreed viewport, links, auth behaviour. */

const WCAG = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"];
const VIEWPORTS: [number, number][] = [[320, 569], [360, 640], [390, 843], [430, 930], [480, 853], [768, 1024], [1024, 768], [1440, 900]];
const PUBLIC = ["/", "/how-it-works", "/for-universities", "/login", "/student/login", "/staff/login", "/student/forgot-password", "/staff/forgot-password", "/reset-password?token=example"];

async function studentSignIn(page: Page) {
  await page.goto("/student/login?next=/student");
  await page.fill("#email", "2023456789@student.campus.example");
  await page.fill("#password", "unimail-demo");
  await page.click("button[type=submit]");
  await page.waitForURL((u) => u.pathname === "/student");
  await expect(page.getByRole("heading", { name: "Your parcels" })).toBeVisible();
}

const noOverflow = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1);

for (const [w, h] of VIEWPORTS) {
  test(`${w}×${h}: every public, sign-in and student page reflows without horizontal scrolling`, async ({ browser }) => {
    const context = await browser.newContext({ viewport: { width: w, height: h }, hasTouch: w < 1024, isMobile: w < 768 });
    const page = await context.newPage();
    for (const path of [...PUBLIC, "/demo/student"]) {
      await page.goto(path);
      await expect(page.locator("h1").first()).toBeVisible();
      expect(await noOverflow(page), `${w}px ${path}`).toBe(true);
    }
    await studentSignIn(page);
    expect(await noOverflow(page), `${w}px /student`).toBe(true);
    await context.close();
  });
}

for (const [w, h] of [[390, 843], [1440, 900]] as const) {
  test(`axe WCAG 2.2 AA rules at ${w}px`, async ({ browser }) => {
    const context = await browser.newContext({ viewport: { width: w, height: h }, hasTouch: w < 1024 });
    const page = await context.newPage();
    const violations: string[] = [];
    const scan = async (label: string) => {
      const r = await new AxeBuilder({ page }).withTags(WCAG).analyze();
      violations.push(...r.violations.map((v) => `${label}: ${v.id} (${v.nodes.length}) ${v.help} → ${v.nodes[0]?.target.join(" ")}`));
    };
    for (const path of [...PUBLIC, "/demo/student"]) {
      await page.goto(path);
      await expect(page.locator("h1").first()).toBeVisible();
      await scan(path);
    }
    await studentSignIn(page);
    await scan("/student");
    await page.getByRole("button", { name: "Account" }).first().click();
    await expect(page.getByRole("dialog")).toBeVisible();
    await page.waitForTimeout(300);
    await scan("/student account open");
    expect(violations).toEqual([]);
    await context.close();
  });
}

test("every internal link on public pages resolves", async ({ page, request }) => {
  const hrefs = new Set<string>();
  for (const path of PUBLIC) {
    await page.goto(path);
    await expect(page.locator("h1").first()).toBeVisible();
    for (const href of await page.locator("a[href]").evaluateAll((as) => as.map((a) => a.getAttribute("href")!))) {
      if (href.startsWith("/") && !href.startsWith("//")) hrefs.add(href.split("#")[0] || "/");
    }
  }
  const broken: string[] = [];
  for (const href of hrefs) {
    const res = await request.get(href);
    if (res.status() >= 400) broken.push(`${href} → ${res.status()}`);
  }
  expect(broken).toEqual([]);
  expect(hrefs.size).toBeGreaterThan(3);
});

test("sign-in: wrong password is announced; password can be shown; students can't open staff pages", async ({ page }) => {
  await page.goto("/student/login?next=/student");
  await page.fill("#email", "2023456789@student.campus.example");
  await page.fill("#password", "wrong-password");
  await page.click("button[type=submit]");
  await expect(page.getByRole("alert").filter({ hasText: /don't match|tidak sepadan/i })).toBeVisible();
  const toggle = page.getByRole("button", { name: /show password|tunjuk/i });
  if (await toggle.count()) {
    await toggle.click();
    await expect(page.locator("#password")).toHaveAttribute("type", "text");
  }
  await page.fill("#password", "unimail-demo");
  await page.click("button[type=submit]");
  await page.waitForURL((u) => u.pathname === "/student");
  await page.goto("/staff");
  // The wrong role is sent to the staff sign-in and sees no staff content.
  await page.waitForURL(/\/staff\/login\?next=/);
  await expect(page.getByRole("navigation", { name: "Staff tasks" })).toHaveCount(0);
});

test("account sheet moves focus inside when it opens (phone)", async ({ browser }) => {
  const context = await browser.newContext({ viewport: { width: 390, height: 843 }, hasTouch: true, isMobile: true });
  const page = await context.newPage();
  await studentSignIn(page);
  await page.getByRole("button", { name: "Account" }).first().click();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toBeVisible();
  expect(await dialog.evaluate((d) => d.contains(document.activeElement))).toBe(true);
  await context.close();
});

test("signing out ends the session for real", async ({ page }) => {
  await studentSignIn(page);
  await page.getByRole("button", { name: "Account" }).first().click();
  await page.getByRole("button", { name: "Sign out" }).click();
  await page.waitForURL(/\/student\/login|\/login/);
  // The HttpOnly cookie is cleared server-side: the API no longer recognises the browser.
  const me = await page.evaluate(async () => (await fetch("/api/auth/me", { credentials: "include" })).status);
  expect(me).toBe(401);
  await page.goto("/student");
  await page.waitForURL(/login/);
});
