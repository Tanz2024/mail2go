import AxeBuilder from "@axe-core/playwright";
import { devices, expect, test, type Browser, type Page } from "@playwright/test";

/**
 * University-grade screens in a real browser (SQLite runtime, synthetic seed):
 * permission-gated administration, accessible dashboards, alternative identity
 * checks at handover and the student's collect-by date — across representative
 * phone, tablet and desktop viewports. Automated checks only: this is not a
 * WCAG conformance claim and not a substitute for VoiceOver/TalkBack testing.
 */

const WCAG = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"];
const ADMIN_PAGES = ["/staff/admin", "/staff/admin/unclaimed", "/staff/admin/policies", "/staff/admin/audit", "/staff/admin/retention", "/staff/admin/monitoring"];

async function signIn(page: Page, email: string, next = "/staff") {
  await page.goto(`/staff/login?next=${next}`);
  await page.fill("#email", email);
  await page.fill("#password", "unimail-demo");
  await page.click("button[type=submit]");
  await page.waitForURL((u) => u.pathname === next.split("?")[0]);
}

const VIEWPORTS = [
  { name: "iPhone 14", use: devices["iPhone 14"] },
  { name: "Pixel 7", use: devices["Pixel 7"] },
  { name: "iPad (gen 7)", use: devices["iPad (gen 7)"] },
  { name: "Desktop 1440", use: { viewport: { width: 1440, height: 900 } } },
];

async function context(browser: Browser, use: object) {
  // Chromium engine for every profile (WebKit isn't installed for this suite).
  const { defaultBrowserType: _ignored, ...rest } = use as { defaultBrowserType?: string };
  void _ignored;
  return browser.newContext(rest);
}

test("a generic parcel officer sees no Administration entry and is refused", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await signIn(page, "rahman@campus.example");
  await expect(page.getByRole("link", { name: "Administration" })).toHaveCount(0);
  await page.getByRole("link", { name: "Work queue" }).first().click();
  await page.goto("/staff/admin");
  await expect(page.getByText("You don't have access to this section.")).toBeVisible();
});

for (const vp of VIEWPORTS) {
  test(`${vp.name}: admin screens pass axe WCAG 2.2 AA rules and reflow without horizontal scrolling`, async ({ browser }) => {
    const ctx = await context(browser, vp.use);
    const page = await ctx.newPage();
    await signIn(page, "supervisor@campus.example");
    for (const path of ADMIN_PAGES) {
      await page.goto(path);
      await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
      await expect(page.getByRole("status").filter({ hasText: /loading|checking/i })).toHaveCount(0, { timeout: 20_000 });
      const results = await new AxeBuilder({ page }).withTags(WCAG).exclude("nextjs-portal").analyze();
      expect(results.violations.map((v) => `${path}: ${v.id} (${v.nodes.length}) ${v.help}`)).toEqual([]);
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
      expect(overflow, `${path} horizontal overflow`).toBeLessThanOrEqual(1);
    }
    await page.goto("/staff/admin");
    await page.screenshot({ path: `test-results/admin-dashboard-${vp.name.replace(/\W+/g, "-")}.png`, fullPage: true, animations: "disabled" });
    await ctx.close();
  });
}

test("dashboard: filters, chart table alternative, keyboard-reachable sections, export", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await signIn(page, "supervisor@campus.example");
  await page.getByRole("link", { name: "Administration" }).click();
  await expect(page.getByRole("heading", { name: "Operations dashboard" })).toBeVisible();
  await expect(page.getByText(/Synthetic demonstration data/)).toBeVisible();
  await page.getByRole("button", { name: "Show table" }).click();
  await expect(page.getByRole("table", { name: /Received and collected per period/ })).toBeVisible();
  await page.getByLabel("Collection centre").selectOption({ label: "Main centre" });
  await expect(page.getByRole("table", { name: /Workload/ }).getByRole("row")).toHaveCount(2);
  const download = page.waitForEvent("download");
  await page.getByRole("button", { name: "Export CSV" }).click();
  expect((await download).suggestedFilename()).toMatch(/\.csv$/);
  // Section navigation is a list of links reachable by keyboard.
  const nav = page.getByRole("navigation", { name: "Administration sections" });
  await nav.getByRole("link", { name: "Audit" }).focus();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("heading", { name: "Audit search & export" })).toBeVisible();
  // Identity & access is university-scoped: not offered to a campus supervisor.
  await expect(nav.getByRole("link", { name: "Identity & access" })).toHaveCount(0);
});

test("handover: mobile student ID with last-4 check; QR verification alone doesn't collect", async ({ page }) => {
  await page.setViewportSize({ width: 412, height: 915 });
  await signIn(page, "rahman@campus.example", "/staff/scan");
  await page.getByLabel("Or enter the pickup code").fill("UM-C3YP-8GUB");
  await page.getByRole("button", { name: "Verify" }).click();
  const confirm = page.getByRole("button", { name: "Confirm handover" });
  await expect(confirm).toBeDisabled();
  await page.getByRole("radio", { name: "Mobile student ID" }).click();
  await expect(page.getByRole("radio", { name: "Mobile student ID" })).toHaveAttribute("aria-checked", "true");
  await page.getByLabel(/Last 4 digits/).fill("0000");
  await page.getByText("I checked the mobile student ID matches").click();
  await confirm.click();
  await expect(page.getByRole("alert").filter({ hasText: "don't match" })).toBeVisible();
  await page.getByLabel(/Last 4 digits/).fill("6677");
  await confirm.click();
  await expect(page.getByRole("heading", { name: "Handover complete" })).toBeVisible();
});

test("no-QR exception is offered only to authorised staff", async ({ browser }) => {
  for (const [email, allowed] of [["rahman@campus.example", false], ["supervisor@campus.example", true]] as const) {
    const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true });
    const page = await ctx.newPage();
    await signIn(page, email, "/staff/scan");
    await page.getByText("Student can't show a QR?").click();
    if (allowed) await expect(page.getByLabel("Why is the QR unavailable?")).toBeVisible();
    else await expect(page.getByText("isn't authorised for no-QR handovers")).toBeVisible();
    await ctx.close();
  }
});

test("student sees a collect-by date and a no-phone alternative in the pickup dialog", async ({ page, browser }) => {
  // Students get a date only from a policy the centre has saved, never from built-in defaults.
  const admin = await (await browser.newContext()).newPage();
  await signIn(admin, "supervisor@campus.example");
  const saved = await admin.evaluate(async () => {
    const csrf = document.cookie.match(/unimail_csrf=([^;]+)/)?.[1] ?? "";
    const list = await (await fetch("/api/admin/policies?centreId=centre-angsana")).json();
    const res = await fetch("/api/admin/policies", { method: "POST", headers: { "content-type": "application/json", "x-csrf-token": csrf }, body: JSON.stringify({ centreId: "centre-angsana", changeNote: "Browser test policy", policy: list.value[0].effective.policy }) });
    return res.status;
  });
  expect(saved).toBe(201);
  await admin.context().close();
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/student/login");
  await page.fill("#email", "2023456789@student.campus.example");
  await page.fill("#password", "unimail-demo");
  await page.click("button[type=submit]");
  await page.waitForURL(/\/student/);
  await page.getByRole("button", { name: /show pickup qr/i }).first().click();
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByTestId("collect-by")).toContainText(/Collect by/);
  await expect(dialog.getByText(/Read the pickup code above to staff/)).toBeVisible();
  const results = await new AxeBuilder({ page }).withTags(WCAG).exclude("nextjs-portal").analyze();
  expect(results.violations.map((v) => `${v.id} (${v.nodes.length}) ${v.help}`)).toEqual([]);
});

test("reduced motion: the loading spinner doesn't animate", async ({ browser }) => {
  const ctx = await browser.newContext({ reducedMotion: "reduce", viewport: { width: 1280, height: 800 } });
  const page = await ctx.newPage();
  await signIn(page, "supervisor@campus.example", "/staff/admin");
  await expect(page.getByRole("heading", { name: "Operations dashboard" })).toBeVisible();
  const animated = await page.evaluate(() => [...document.querySelectorAll("*")].filter((el) => getComputedStyle(el).animationName !== "none" && getComputedStyle(el).animationDuration !== "0s").map((el) => `${el.tagName}.${String(el.className).slice(0, 80)} ${getComputedStyle(el).animationName}`));
  expect(animated).toEqual([]);
  await ctx.close();
});
