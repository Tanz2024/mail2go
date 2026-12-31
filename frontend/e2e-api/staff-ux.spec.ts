import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";

/** UX and accessibility checks for the staff area (real API, fresh database). */

const WCAG = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"];

async function signIn(page: Page, next = "/staff") {
  await page.goto(`/staff/login?next=${next}`);
  await page.fill("#email", "rahman@campus.example");
  await page.fill("#password", "unimail-demo");
  await page.click("button[type=submit]");
  await page.waitForURL((u) => u.pathname === next.split("?")[0]);
}

const navTop = (page: Page) => page.getByRole("navigation", { name: "Staff tasks" }).evaluate((el) => el.getBoundingClientRect().top);

test.describe("320 × 638 phone", () => {
  test.use({ viewport: { width: 320, height: 638 }, hasTouch: true, isMobile: true });

  test("Today: first actionable task is visible without scrolling", async ({ page }) => {
    await signIn(page);
    const first = page.locator(`section[aria-labelledby^=today-] a[href*="parcels?id="]`).first();
    const box = (await first.boundingBox())!;
    expect(box.y + box.height).toBeLessThanOrEqual(await navTop(page));
  });

  test("Parcels: one compact filter offers every status with its count", async ({ page }) => {
    await signIn(page, "/staff/parcels");
    const filter = page.getByLabel("Show");
    await expect(filter.locator("option")).toHaveCount(6);
    await expect(filter.locator("option").first()).toHaveText(/^Active \(\d+\)$/);
    const b = (await filter.boundingBox())!;
    expect(b.x + b.width).toBeLessThanOrEqual(320);
    expect(b.height).toBeGreaterThanOrEqual(44);
    await filter.selectOption("ready");
    await page.waitForURL(/filter=ready/);
    await expect(page.getByRole("tablist", { name: "Status filter" })).toBeHidden();
  });

  test("bottom navigation never covers the end of a page", async ({ page }) => {
    await signIn(page, "/staff/parcels?id=p-006");
    await expect(page.getByRole("heading", { name: "Problem with this parcel?" })).toBeVisible();
    await page.evaluate(() => {
      document.documentElement.style.scrollBehavior = "auto";
      window.scrollTo(0, document.documentElement.scrollHeight);
    });
    const lastItem = page.locator("main").getByRole("button").last();
    const b = (await lastItem.boundingBox())!;
    expect(b.y + b.height).toBeLessThanOrEqual(await navTop(page));
  });

  test("Register: error summary lists problems, takes focus and links to fields", async ({ page }) => {
    await signIn(page, "/staff/register");
    await page.getByRole("button", { name: "Save & scan next" }).click();
    const summary = page.getByRole("alert").filter({ hasText: "There is a problem" });
    await expect(summary).toBeFocused();
    await summary.getByRole("link", { name: /tracking number/ }).click();
    await expect(page.locator("#tracking")).toBeFocused();
  });

  test("Register: shelf identifier and reasons are never cut off", async ({ page }) => {
    await signIn(page, "/staff/register");
    await page.fill("#label-id", "2023456789");
    await expect(page.locator('[data-match="verified"]')).toBeVisible();
    const shelf = page.getByTestId("selected-shelf");
    expect(await shelf.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
    const truncated = await page.locator("main").evaluate((m) => [...m.querySelectorAll("p,span")].filter((el) => getComputedStyle(el).textOverflow === "ellipsis" && el.scrollWidth > el.clientWidth && el.closest("[aria-labelledby=reg-shelf]")).length);
    expect(truncated).toBe(0);
  });

  test("Readiness: ordered checks, one reason, missing shelf offers an action", async ({ page }) => {
    // p-003 is "received" without a shelf: start processing, then open readiness.
    await signIn(page, "/staff/parcels?id=p-003");
    await page.getByRole("button", { name: "Start processing" }).click();
    const panel = page.locator("section[aria-labelledby=ready-h]");
    await expect(panel.getByRole("button", { name: "Assign shelf" })).toBeVisible();
    await expect(panel.getByText("Assign a shelf first.")).toBeVisible();
    await expect(panel.locator("li")).toHaveCount(3);
    await expect(panel.getByText("No shelf assigned")).toHaveCount(0); // not repeated
    await expect(panel.getByRole("button", { name: /Mark ready/ })).toBeDisabled();
  });

  test("camera that never starts ends in a clear message with retry", async ({ page }) => {
    await page.addInitScript(() => {
      Object.defineProperty(navigator, "mediaDevices", { configurable: true, value: { getUserMedia: () => new Promise(() => {}), enumerateDevices: async () => [] } });
    });
    await page.clock.install();
    await signIn(page, "/staff/scan");
    // The camera starts by itself on this page.
    await expect(page.getByText(/Starting camera/)).toBeVisible();
    await page.clock.runFor(11_000);
    await expect(page.getByText("The camera is taking too long to start")).toBeVisible();
    await expect(page.getByRole("button", { name: "Try camera again" })).toBeVisible();
    await expect(page.locator("#manual")).toBeEditable();
  });

  test("text enlarged to 200% still reflows without horizontal scrolling", async ({ page }) => {
    await signIn(page, "/staff/register");
    await page.addStyleTag({ content: "html { font-size: 200% !important; }" });
    for (const path of ["/staff", "/staff/register", "/staff/scan", "/staff/parcels"]) {
      await page.goto(path);
      await page.addStyleTag({ content: "html { font-size: 200% !important; }" });
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), path).toBe(true);
    }
  });

  test("demo controls are tucked into one menu and absent from /staff", async ({ page }) => {
    await page.goto("/demo/staff");
    const toggle = page.getByRole("button", { name: /Demo options/ });
    await expect(toggle).toBeVisible();
    await expect(page.getByRole("button", { name: "Student", exact: true })).toBeHidden();
    await toggle.click();
    await expect(page.getByRole("button", { name: "Student", exact: true })).toBeVisible();
    // Resetting lives on the demo control page, away from the everyday menu.
    await expect(page.getByRole("button", { name: /Reset demo/ })).toHaveCount(0);
    await page.goto("/demo/control");
    await expect(page.getByRole("button", { name: "Reset demo data" })).toBeVisible();
    await signIn(page);
    await expect(page.getByText(/Demo options|Reset demo/)).toHaveCount(0);
  });
});

test.describe("accessibility (axe, WCAG 2.2 AA rules)", () => {
  for (const [w, h] of [[390, 843], [1440, 900]] as const) {
    test(`${w}px staff screens`, async ({ browser }) => {
      const context = await browser.newContext({ viewport: { width: w, height: h }, hasTouch: w < 1024 });
      const page = await context.newPage();
      await signIn(page);
      for (const path of ["/staff", "/staff/register", "/staff/scan", "/staff/parcels", "/staff/parcels?id=p-006", "/staff/collections", "/staff/activity"]) {
        await page.goto(path);
        await expect(page.locator("main h1").first()).toBeAttached();
        if (path === "/staff/register") await expect(page.locator("button[aria-pressed=true][title]").first()).toBeVisible();
        // Colours are measured at rest, not halfway through a fade.
        await page.evaluate(() => Promise.all(document.getAnimations().filter((a) => a.effect?.getComputedTiming().endTime !== Infinity).map((a) => a.finished.catch(() => undefined))));
        const results = await new AxeBuilder({ page }).withTags(WCAG).exclude("nextjs-portal").analyze();
        expect(results.violations.map((v) => `${path}: ${v.id} (${v.nodes.length}) ${v.help}`)).toEqual([]);
      }
      await context.close();
    });
  }

  test("keyboard focus is always visible", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await signIn(page, "/staff/register");
    for (let i = 0; i < 12; i++) {
      await page.keyboard.press("Tab");
      // The Next.js dev indicator (nextjs-portal) only exists in development; skip it.
      if (await page.evaluate(() => !document.activeElement || document.activeElement === document.body || document.activeElement.tagName === "NEXTJS-PORTAL")) continue;
      const outline = await page.evaluate(() => {
        const el = document.activeElement as HTMLElement | null;
        if (!el || el === document.body) return "none";
        const s = getComputedStyle(el);
        return s.outlineStyle !== "none" && parseFloat(s.outlineWidth) > 0 ? "outline" : s.boxShadow !== "none" ? "ring" : "none";
      });
      expect(outline, `tab stop ${i + 1}`).not.toBe("none");
    }
  });

  test("reduced motion disables sheet animation", async ({ page }) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.setViewportSize({ width: 390, height: 843 });
    await signIn(page);
    await page.getByRole("button", { name: "Account and more" }).click();
    const duration = await page.getByRole("dialog", { name: "More" }).evaluate((el) => parseFloat(getComputedStyle(el).animationDuration));
    expect(duration).toBeLessThan(0.01);
  });
});
