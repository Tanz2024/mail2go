import { expect, test, type Browser, type Page } from "@playwright/test";

const PASSWORD = "unimail-demo";
const STAFF = "rahman@campus.example";
const AINA = "2023456789@student.campus.example";

async function signedIn(browser: Browser, email: string, next: string): Promise<Page> {
  const page = await (await browser.newContext()).newPage();
  await page.goto(`/login?next=${next}`);
  await page.fill("#email", email);
  await page.fill("#password", PASSWORD);
  await page.click("button[type=submit]");
  await page.waitForURL((url) => url.pathname === next);
  return page;
}

test("protected routes redirect to login, and bad passwords are rejected", async ({ page }) => {
  await page.goto("/staff");
  await page.waitForURL(/\/login\?next=%2Fstaff/);
  await page.fill("#email", STAFF);
  await page.fill("#password", "wrong");
  await page.click("button[type=submit]");
  await expect(page.getByText(/don't match an account/)).toBeVisible();
});

test("a student account cannot open the staff workspace", async ({ browser }) => {
  const page = await signedIn(browser, AINA, "/student");
  await page.goto("/staff");
  // The wrong role is sent to the staff sign-in, and the API refuses the student's session.
  await page.waitForURL(/\/staff\/login\?next=%2Fstaff/);
  await expect(page.getByRole("navigation", { name: "Staff tasks" })).toHaveCount(0);
  expect((await page.request.get("/api/staff/queue/summary")).status()).toBe(403);
});

test("full lifecycle through the UI: ready → student QR → handover → single use → email recorded", async ({ browser }) => {
  const staff = await signedIn(browser, STAFF, "/staff");

  await staff.goto("/staff/parcels?id=p-001");
  // All three confirmations are required: Mark ready stays disabled until the last one.
  const markReady = staff.getByRole("button", { name: /Mark ready/ });
  for (const label of ["Recipient matches the label", "Shelf location is correct", "Parcel is on the shelf"]) {
    await expect(markReady).toBeDisabled();
    await staff.getByRole("checkbox", { name: label }).check();
  }
  await expect(markReady).toBeEnabled();
  await markReady.click();
  await expect(staff.getByText(/Pickup code UM-••••-/).first()).toBeVisible();
  await expect(staff.getByText("Ready email queued").first()).toBeVisible();

  const student = await signedIn(browser, AINA, "/student");
  await student.getByRole("button", { name: /Show pickup QR/i }).first().click();
  await expect(student.getByText(/Valid until/)).toBeVisible();
  const code = (await student.getByText(/^UM-[A-Z0-9]{4}-[A-Z0-9]{4}$/).textContent())!.trim();
  expect(code).toMatch(/^UM-[A-Z0-9]{4}-[A-Z0-9]{4}$/);

  await staff.goto("/staff/scan");
  await expect(staff.getByText("Demo scan simulator")).toHaveCount(0);
  await staff.fill("#manual", code);
  await staff.getByRole("button", { name: /Verify/ }).click();
  await staff.getByText(/I checked the student ID card matches/).click();
  await staff.getByRole("button", { name: /Confirm handover/ }).click();
  await expect(staff.getByText(/handed over|Collected|collected/).first()).toBeVisible();

  await staff.goto("/staff/scan");
  await staff.fill("#manual", code);
  await staff.getByRole("button", { name: /Verify/ }).click();
  await expect(staff.getByText(/already been handed over/)).toBeVisible();

  await student.reload();
  const row = student.locator("li", { hasText: "MY123456789" });
  await expect(row.getByText("Collected", { exact: true })).toBeVisible();
  await expect(row.getByRole("button", { name: /Show pickup QR/i })).toHaveCount(0);

  await staff.goto("/staff/activity");
  await expect(staff.getByText("pickup", { exact: false }).first()).toBeVisible();
  await expect(async () => {
    await staff.reload(); // the page also refreshes by itself; reloading keeps this quick
    await expect(staff.getByText(/Your parcel is ready for collection — MY123456789/)).toBeVisible({ timeout: 2_000 });
    // The test server only logs mail, and the log says so instead of claiming it was sent.
    await expect(staff.getByText(/LOG_ONLY: logged, not delivered/).first()).toBeVisible({ timeout: 2_000 });
  }).toPass({ timeout: 15_000 });
});

test("logout ends the session", async ({ browser }) => {
  const staff = await signedIn(browser, STAFF, "/staff");
  await staff.getByRole("button", { name: "Sign out" }).first().click();
  await staff.waitForURL(/\/login$/);
  await staff.goto("/staff");
  await staff.waitForURL(/\/login\?next=/);
});
