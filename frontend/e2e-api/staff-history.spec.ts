import { expect, request, test, type Page } from "@playwright/test";

const API = "http://127.0.0.1:4002/api";

async function signIn(page: Page, next: string) {
  await page.goto(`/staff/login?next=${next}`);
  await page.fill("#email", "rahman@campus.example");
  await page.fill("#password", "unimail-demo");
  await page.click("button[type=submit]");
  await page.waitForURL((u) => u.pathname === next);
}

test.beforeAll(async () => {
  // Enough history to need several pages.
  const ctx = await request.newContext({ baseURL: `${API}/` });
  const { token } = await (await ctx.post("auth/login", { data: { email: "rahman@campus.example", password: "unimail-demo" } })).json();
  const h = { authorization: `Bearer ${token}` };
  for (let i = 0; i < 30; i++) {
    await ctx.post("staff/parcels", { headers: h, data: { trackingNumber: `HIST${Date.now().toString().slice(-6)}${String(i).padStart(2, "0")}`, courier: "Pos Laju", size: "S", studentId: null, labelName: "History Test", collectionCentreId: "centre-angsana" } });
  }
});

test("Activity pages through server-side history; search resets to page 1", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 843 });
  await signIn(page, "/staff/activity");
  const pager = page.getByRole("navigation", { name: "Activity pages" });
  await expect(pager.getByText(/Page 1 of [2-9]/)).toBeVisible();
  const firstPageFirstRow = await page.locator("main .divide-y > div").first().textContent();
  await pager.getByRole("button", { name: "Next" }).click();
  await expect(pager.getByText(/Page 2 of/)).toBeVisible();
  expect(await page.locator("main .divide-y > div").first().textContent()).not.toBe(firstPageFirstRow);
  await expect(pager.getByRole("button", { name: "Previous" })).toBeEnabled();

  const tracking = (await page.locator("main .divide-y > div .font-mono").first().textContent())!.trim();
  await page.fill("#activity-q", tracking);
  await expect(pager.getByText(/Page 1 of 1/)).toBeVisible();
  for (const row of await page.locator("main .divide-y > div .font-mono").all()) await expect(row).toHaveText(tracking);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true);
});

test("Collections shows paged handovers with an empty state for no matches", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 843 });
  await signIn(page, "/staff/collections");
  await expect(page.getByRole("navigation", { name: "Collections pages" }).or(page.getByText("No collections yet"))).toBeVisible();
  await page.getByLabel("Search collections").fill("NO-SUCH-PARCEL-XYZ");
  await expect(page.getByText("No collections yet")).toBeVisible();
});
