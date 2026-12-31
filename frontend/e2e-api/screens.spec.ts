import { expect, test, type Page } from "@playwright/test";
import { mkdirSync } from "node:fs";
import { join } from "node:path";

/**
 * Viewport-sized screenshots for design review (run with SCREENS=before|after).
 * Viewport captures show exactly what a phone shows; full-page captures are
 * also saved, where fixed bars appear mid-page by design of the capture.
 */
const PHASE = process.env.SCREENS;
test.skip(!PHASE, "set SCREENS=before|after to capture");
const OUT = join(__dirname, "..", "..", "docs", "screenshots", PHASE ?? "none");

const SIZES: [number, number][] = [[320, 638], [390, 843], [430, 930], [1440, 900]];
const PAGES: [string, string][] = [["today", ""], ["register", "/register"], ["pickup", "/scan"], ["parcels", "/parcels"], ["readiness", "/parcels?id=p-006"]];

async function signIn(page: Page) {
  await page.goto("/staff/login?next=/staff");
  await page.fill("#email", "rahman@campus.example");
  await page.fill("#password", "unimail-demo");
  await page.click("button[type=submit]");
  await page.waitForURL((u) => u.pathname === "/staff");
}

for (const [w, h] of SIZES) {
  for (const area of ["staff", "demo/staff"]) {
    test(`${area} ${w}x${h}`, async ({ browser }) => {
      mkdirSync(OUT, { recursive: true });
      const context = await browser.newContext({ viewport: { width: w, height: h }, hasTouch: w < 1024, isMobile: w < 768, deviceScaleFactor: 2 });
      const page = await context.newPage();
      if (area === "staff") await signIn(page);
      for (const [name, path] of PAGES) {
        await page.goto(`/${area}${path}`);
        await expect(page.locator("main h1, main h2").first()).toBeVisible();
        await page.waitForTimeout(400);
        const tag = `${area.replace("/", "-")}-${name}-${w}`;
        await page.screenshot({ path: join(OUT, `${tag}.png`) });
        if (w < 1024) await page.screenshot({ path: join(OUT, `${tag}-full.png`), fullPage: true });
      }
      await context.close();
    });
  }
}
