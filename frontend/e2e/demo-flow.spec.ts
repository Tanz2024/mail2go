import { expect, test, type Page } from "@playwright/test";

/** Fails the test on hydration errors or uncaught exceptions. */
function guardConsole(page: Page) {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => {
    if (m.type() !== "error") return;
    // This suite runs without the API server and without internet access: requests to /api and to other
    // hosts can't succeed. Everything else, including a missing file of our own, still fails the test.
    const url = m.location().url;
    if (/^Failed to load resource/.test(m.text()) && url && (/\/api\//.test(url) || !new URL(url).hostname.includes("localhost"))) return;
    errors.push(`${m.text()} ${url}`);
  });
  return errors;
}

test.beforeEach(async ({ page }) => {
  await page.goto("/");
  await page.evaluate(() => {
    localStorage.clear();
    localStorage.setItem("unimail-locale", "en");
  });
  await page.reload();
});

test("landing page and every route render without errors", async ({ page }) => {
  const errors = guardConsole(page);
  for (const path of [
    "/",
    "/how-it-works",
    "/demo/student",
    "/student",
    "/demo/student/parcels",
    "/demo/student/parcels/p-001",
    "/demo/student/pickup/p-001",
    "/demo/student/notifications",
    "/demo/student/profile",
    "/demo/staff",
    "/demo/staff/register",
    "/demo/staff/parcels",
    "/demo/staff/scan",
    "/demo/staff/collections",
    "/demo/presentation",
  ]) {
    await page.goto(path);
    await expect(page.locator("h1").first()).toBeVisible();
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    expect(overflow, `horizontal overflow on ${path}`).toBeLessThanOrEqual(1);
  }
  expect(errors).toEqual([]);
});

/** On phones the demo controls live behind one "Demo options" button. */
async function openDemoMenu(page: import("@playwright/test").Page) {
  const toggle = page.getByRole("button", { name: /Demo options/ });
  if (await toggle.isVisible()) await toggle.click();
}

test("scenarios A–D and F: not ready → ready → collected → reuse blocked → reset", async ({ page }) => {
  const errors = guardConsole(page);
  const row = () => page.locator("li", { hasText: "MY123456789" });

  // A — not ready: in progress, no pickup QR
  await page.goto("/demo/student");
  await expect(row().getByText("Being prepared")).toBeVisible();
  await expect(row().getByRole("button", { name: /Show pickup QR/i })).toHaveCount(0);

  // B — staff verifies and marks ready
  await page.goto("/demo/staff/parcels?id=p-001");
  await page.getByRole("checkbox", { name: /^Recipient matches the label/ }).check();
  await page.getByRole("checkbox", { name: /^Shelf location is correct/ }).check();
  await page.getByRole("checkbox", { name: /^Parcel is on the shelf/ }).check();
  await page.getByRole("button", { name: /Mark ready & notify student/ }).click();
  await expect(page.getByText("Demo email generated — not actually sent")).toBeVisible();

  await openDemoMenu(page);
  await page.getByRole("button", { name: "Student", exact: true }).click();
  await expect(row().getByText("Ready for pickup")).toBeVisible();
  await row().getByRole("button", { name: /Show pickup QR/i }).click();
  const code = (await page.getByText(/^UM-[A-Z0-9]{4}-[A-Z0-9]{4}$/).textContent())!.trim();

  // C — staff scans & hands over (never automatic)
  await page.goto("/demo/staff/scan");
  await page.getByLabel("Or enter the pickup code").fill(code);
  await page.getByRole("button", { name: "Verify" }).click();
  await expect(page.getByTestId("pickup-shelf")).toHaveText("B-04-12");
  await expect(page.getByRole("button", { name: /Confirm handover/ })).toBeDisabled();
  await page.getByRole("checkbox", { name: /^I checked the student ID card matches/ }).check();
  await page.getByRole("button", { name: /Confirm handover/ }).click();
  await expect(page.getByRole("heading", { name: "Handover complete" })).toBeVisible();

  // D — reuse is blocked
  await page.getByRole("button", { name: "Scan next student" }).click();
  await page.getByLabel("Or enter the pickup code").fill(code);
  await page.getByRole("button", { name: "Verify" }).click();
  await expect(page.getByRole("heading", { name: "This parcel has already been handed over. Do not release it again." })).toBeVisible();

  // F — reset, from the demo control page
  await page.goto("/demo/control");
  await page.getByRole("button", { name: "Reset demo data" }).click();
  await page.goto("/demo/student");
  await expect(row().getByText("Being prepared")).toBeVisible();

  expect(errors).toEqual([]);
});

test("scenario E: register with smart shelf suggestion", async ({ page }) => {
  await page.goto("/demo/staff/register");
  const tracking = page.getByRole("textbox", { name: "Tracking number" });
  await expect(page.getByText(/focus this field first/i)).toBeVisible();

  // A USB/Bluetooth scanner types into the focused field; its Enter moves on instead of saving.
  await tracking.focus();
  await page.keyboard.type("E2E000111222");
  await page.keyboard.press("Enter");
  const label = page.getByRole("textbox", { name: "Name on label" });
  await expect(label).toBeFocused();

  // Scanning into the wrong field never overwrites the tracking number.
  await page.keyboard.type("WRONGFIELD");
  await expect(tracking).toHaveValue("E2E000111222");
  await expect(label).toHaveValue("WRONGFIELD");

  // A scanner that sends Tab moves the focus but saves nothing.
  await tracking.focus();
  await page.keyboard.press("Tab");
  await expect(tracking).not.toBeFocused();
  await expect(tracking).toHaveValue("E2E000111222");
  await expect(page.getByText(/^Saved/)).toHaveCount(0);

  await page.getByRole("combobox", { name: "Courier" }).selectOption("Pos Laju");
  await label.fill("Nur Aina Sofea binti Azman");
  // The current intake resolves the identifier printed on the label automatically.
  // A courier barcode is only tracking; it is never treated as recipient identity.
  await page.getByRole("textbox", { name: "ID on label (optional)" }).fill("2023456789");
  await expect(page.locator('[data-match="verified"]')).toBeVisible();
  // Best rule-based shelf is preselected and shown prominently.
  const shelf = (await page.getByTestId("selected-shelf").textContent())!.trim();
  await expect(page.getByText("Suggested shelf")).toBeVisible();
  await page.getByRole("button", { name: "Register & Notify" }).click();
  await expect(page.getByText(/Saved · Nur Aina Sofea binti Azman/)).toBeVisible();
  await expect(page.getByRole("textbox", { name: "Tracking number" })).toHaveValue("");
  await expect(page.getByRole("status").filter({ hasText: `E2E000111222 · ${shelf}` })).toBeVisible();

  // Duplicate prevention
  // A successful save is already reset to the next intake state; no dashboard
  // navigation or extra confirmation tap is required.
  await page.getByRole("textbox", { name: "Tracking number" }).fill("e2e000111222");
  await expect(page.getByText("Already registered")).toBeVisible();
  await expect(page.getByRole("button", { name: "Save & scan next" })).toBeDisabled();
});

test("pickup code field accepts a keyboard-style scanner without the camera", async ({ page }) => {
  await page.goto("/demo/staff/scan");
  const manual = page.getByLabel("Or enter the pickup code");
  await manual.focus();
  await page.keyboard.type("UM-AAAA-AAAA");
  await manual.press("Enter");
  // The refusal screen proves that Enter sent the code through normal verification.
  await expect(page.getByRole("button", { name: /scan again/i })).toBeVisible();

  // Tab only moves the focus.
  await page.goto("/demo/staff/scan");
  await manual.focus();
  await page.keyboard.type("UM-BBBB-BBBB");
  await page.keyboard.press("Tab");
  await expect(page.getByRole("button", { name: "Verify" })).toBeFocused();
});

test("staff Queue stays compact, counted and usable across mobile, tablet and desktop widths", async ({ page }) => {
  for (const viewport of [
    { width: 320, height: 640 },
    { width: 375, height: 812 },
    { width: 390, height: 844 },
    { width: 430, height: 932 },
    { width: 768, height: 1024 },
    { width: 1440, height: 900 },
  ]) {
    await page.setViewportSize(viewport);
    await page.goto("/demo/staff");
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
    await expect(page.locator("#main-content").getByRole("link", { name: /register parcel/i })).toBeVisible();
    await expect(page.locator("#main-content").getByRole("link", { name: /pickup|hand over parcel/i })).toBeVisible();
    for (const name of ["All", "Processing", "Ready", "Exceptions"]) {
      await expect(page.getByRole("tab", { name: new RegExp(`^${name}: \\d+$`, "i") })).toBeVisible();
    }
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    expect(overflow, `horizontal overflow at ${viewport.width}px`).toBeLessThanOrEqual(1);
  }

  await page.getByRole("tab", { name: /^Exceptions: \d+$/i }).click();
  await expect(page.getByRole("tab", { name: /^Exceptions: \d+$/i })).toHaveAttribute("aria-selected", "true");
  await page.keyboard.press("Tab");
  await expect(page.locator(":focus")).toBeVisible();
});
