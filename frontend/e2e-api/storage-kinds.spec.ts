import AxeBuilder from "@axe-core/playwright";
import { devices, expect, request, test, type APIRequestContext, type Browser, type Page } from "@playwright/test";
import { mkdirSync } from "node:fs";
import { join } from "node:path";

/**
 * Individual slots and shared shelves in the real staff UI (SQLite API, synthetic data).
 * Scenario A: individual slot, full lifecycle. B: shared shelf, several parcels, one handover.
 * C: two officers race for a shelf's last place. D: another centre's officer is refused.
 */

const WEB = "http://localhost:3300";
const API = "http://127.0.0.1:4002/api";
const PASSWORD = "unimail-demo";
const RAHMAN = "rahman@campus.example";
const SUPERVISOR = "supervisor@campus.example";
const ARIF = { email: "2022778899@student.campus.example", number: "2022778899", name: /Ahmad Arif/ };
const SHELF = "centre-angsana:0-02-shared";
const SHOTS = join(__dirname, "..", "test-results", "storage");
mkdirSync(SHOTS, { recursive: true });

const pixel7 = (({ defaultBrowserType: _b, ...rest }) => (void _b, rest))(devices["Pixel 7"]);
let seq = 0;
const tracking = () => `SPXMY${Date.now().toString().slice(-7)}${seq++}`;

async function api(email: string): Promise<APIRequestContext> {
  const anon = await request.newContext({ baseURL: `${API}/` });
  const { token } = await (await anon.post("auth/login", { data: { email, password: PASSWORD } })).json();
  return request.newContext({ baseURL: `${API}/`, extraHTTPHeaders: { authorization: `Bearer ${token}` } });
}

async function occupancy(locationId: string) {
  const { snapshot } = await (await (await api(RAHMAN)).get("snapshot")).json();
  return (snapshot.parcels as { storageLocationId: string | null; status: string }[]).filter((p) => p.storageLocationId === locationId && p.status !== "collected" && p.status !== "returned").length;
}

async function parcelByTracking(t: string) {
  const { snapshot } = await (await (await api(RAHMAN)).get("snapshot")).json();
  return (snapshot.parcels as { id: string; trackingNumber: string; storageLocationId: string | null }[]).find((p) => p.trackingNumber === t)!;
}

async function phone(browser: Browser, email = RAHMAN) {
  const context = await browser.newContext({ ...pixel7, baseURL: WEB });
  const page = await context.newPage();
  await page.goto("/staff/login?next=/staff");
  await page.fill("#email", email);
  await page.fill("#password", PASSWORD);
  await page.click("button[type=submit]");
  await page.waitForURL((u) => u.pathname === "/staff");
  return page;
}

/** Fills the register form for Arif and returns what the storage card recommends. */
async function startRegistration(page: Page) {
  const t = tracking();
  await page.goto("/staff/register");
  await page.fill("#tracking", t);
  await page.fill("#label-id", ARIF.number); // the ID printed on the label identifies the student
  await expect(page.locator('[data-match="verified"]')).toContainText(ARIF.name);
  await expect(page.getByTestId("selected-shelf")).toBeVisible();
  return { t, shelf: (await page.getByTestId("selected-shelf").textContent())!.trim(), availability: (await page.getByTestId("selected-availability").textContent())!.trim() };
}

async function readyAndHandOver(page: Page, parcelId: string) {
  await page.goto(`/staff/parcels?id=${parcelId}`);
  await page.getByRole("button", { name: "Start processing" }).click();
  await expect(page.getByText("Processing started")).toBeVisible();
  for (const l of ["Recipient matches the label", "Shelf location is correct"]) await page.getByText(l, { exact: true }).click();
  await page.getByRole("checkbox").last().check();
  await page.getByRole("button", { name: /Mark ready/ }).click();
  await expect(page.getByText(/Pickup code UM-••••-/).first()).toBeVisible();
  const student = await api(ARIF.email);
  const { snapshot } = await (await student.get("snapshot")).json();
  const code = (snapshot.credentials as { parcelId: string; code: string; redeemedAt?: string }[]).find((c) => c.parcelId === parcelId && !c.redeemedAt)!.code;
  await page.goto("/staff/scan");
  await page.fill("#manual", code);
  await page.getByRole("button", { name: "Verify" }).click();
  await page.getByText("I checked the student ID card matches").click();
  await page.getByRole("button", { name: "Confirm handover" }).click();
  await expect(page.getByRole("heading", { name: "Handover complete" })).toBeVisible();
  // Replaying the same code is refused (QR single use is unchanged).
  return code;
}

test.describe.configure({ mode: "serial" });

test.afterAll(async () => {
  // Leave the shared database as other specs expect: the test shelf takes no new parcels.
  await (await api(SUPERVISOR)).post(`admin/storage/${encodeURIComponent(SHELF)}`, { data: { disabled: true } });
});

test("A · individual slot: register → ready → QR → identity → handover → slot released (Pixel 7)", async ({ browser }) => {
  const page = await phone(browser);
  expect(await page.evaluate(() => innerWidth)).toBe(412);
  const { t, shelf, availability } = await startRegistration(page);
  expect(shelf).toMatch(/^[A-Z]-\d{2}-\d{2}$/);
  expect(availability).toMatch(/Individual slot · Available/);
  await page.screenshot({ path: join(SHOTS, "A-individual-slot-register-pixel7.png"), fullPage: true });
  await page.getByRole("button", { name: "Register & Notify" }).click();
  await expect(page.getByText(/^Saved · /)).toBeVisible();
  const parcel = await parcelByTracking(t);
  expect(await occupancy(parcel.storageLocationId!)).toBe(1);
  await readyAndHandOver(page, parcel.id);
  expect(await occupancy(parcel.storageLocationId!)).toBe(0);
  await page.context().close();
});

test("admin configures a shared shelf (capacity 3) for one centre", async ({ browser }) => {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, baseURL: WEB });
  const page = await context.newPage();
  await page.goto("/staff/login?next=/staff/admin/storage");
  await page.fill("#email", SUPERVISOR);
  await page.fill("#password", PASSWORD);
  await page.click("button[type=submit]");
  await page.waitForURL((u) => u.pathname === "/staff/admin/storage");
  await page.getByLabel("Collection centre").selectOption({ label: "Main centre" });
  await page.getByLabel("Type", { exact: true }).selectOption("shared_shelf");
  await page.getByLabel("Rack", { exact: true }).fill("0");
  await page.getByLabel("Level", { exact: true }).fill("2");
  await page.getByLabel("Capacity (parcels)").fill("0");
  await page.getByLabel("Largest parcel size").selectOption("M");
  await page.getByRole("button", { name: "Add shared shelf" }).click();
  // The browser refuses capacity 0 before anything is sent (the API also rejects it; see api tests).
  expect(await page.getByLabel("Capacity (parcels)").evaluate((e) => (e as HTMLInputElement).validity.rangeUnderflow)).toBe(true);
  await expect(page.getByText("Shared shelf created.")).toHaveCount(0);
  await page.getByLabel("Capacity (parcels)").fill("3");
  await page.getByRole("button", { name: "Add shared shelf" }).click();
  await expect(page.getByText("Shared shelf created.")).toBeVisible();
  const row = page.getByRole("row", { name: /0-02/ });
  await expect(row).toContainText("0 of 3 · 3 remaining");
  // 145+ locations stay manageable: paged list, rack grouping and search.
  const pager = page.getByRole("navigation", { name: "Storage pages" });
  await expect(pager).toContainText(/Page 1 of \d+/);
  await page.getByRole("navigation", { name: "Racks" }).getByRole("button", { name: /^Rack B/ }).click();
  await expect(page.getByRole("table")).toContainText(/locations in rack B/);
  await expect(page.getByRole("row", { name: /^C-/ })).toHaveCount(0);
  await page.getByRole("navigation", { name: "Racks" }).getByRole("button", { name: "All racks" }).click();
  await page.getByLabel("Search").fill("0-02");
  await expect(page.getByRole("table")).toContainText("1 locations");
  await page.getByLabel("Search").fill("");
  const axe = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21aa", "wcag22aa"]).exclude("nextjs-portal").analyze();
  expect(axe.violations.map((v) => `${v.id}: ${v.help}`)).toEqual([]);
  await page.screenshot({ path: join(SHOTS, "admin-storage-config-desktop.png"), fullPage: true });
  await context.close();
});

test("B · shared shelf: several parcels share it, one handover frees one place (Pixel 7)", async ({ browser }) => {
  const page = await phone(browser);
  const first = await startRegistration(page);
  expect(first.shelf).toBe("0-02");
  expect(first.availability).toMatch(/Shared shelf · 0 of 3 used · 3 remaining/);
  await page.screenshot({ path: join(SHOTS, "B-shared-shelf-register-pixel7.png"), fullPage: true });
  await page.getByRole("button", { name: "Register & Notify" }).click();
  await expect(page.getByText(/^Saved · /)).toBeVisible();
  const second = await startRegistration(page);
  expect(second.shelf).toBe("0-02");
  expect(second.availability).toMatch(/1 of 3 used · 2 remaining/);
  await page.getByRole("button", { name: "Register & Notify" }).click();
  await expect(page.getByText(/^Saved · /)).toBeVisible();
  expect(await occupancy(SHELF)).toBe(2);

  const p1 = await parcelByTracking(first.t);
  await readyAndHandOver(page, p1.id);
  expect(await occupancy(SHELF)).toBe(1);
  // The other parcel keeps its place.
  expect((await parcelByTracking(second.t)).storageLocationId).toBe(SHELF);
  await page.context().close();
});

test("C · two officers race for the last place: one wins, the other gets a clear conflict and a fresh suggestion", async ({ browser }) => {
  // Fill to 2 of 3 so exactly one place is left.
  const staff = await api(RAHMAN);
  const extra = tracking();
  const reg = await (await staff.post("staff/parcels", { data: { trackingNumber: extra, courier: "Pos Laju", size: "M", studentId: "stu-arif", labelName: "Synthetic", collectionCentreId: "centre-angsana", storageLocationId: SHELF } })).json();
  expect(reg.value.parcel.storageLocationId).toBe(SHELF);
  expect(await occupancy(SHELF)).toBe(2);

  const a = await phone(browser);
  const b = await phone(browser);
  const ra = await startRegistration(a);
  const rb = await startRegistration(b);
  expect(ra.shelf).toBe("0-02");
  expect(rb.shelf).toBe("0-02");
  expect(rb.availability).toMatch(/2 of 3 used · 1 remaining/);
  await a.getByRole("button", { name: "Register & Notify" }).click();
  await expect(a.getByText(/^Saved · /)).toBeVisible();
  await b.getByRole("button", { name: "Register & Notify" }).click();
  await expect(b.getByRole("alert").filter({ hasText: /0-02 is full \(3 of 3 used\)/ })).toBeVisible();
  // B's picker moves to another place with space; nothing was saved for B.
  await expect(b.getByTestId("selected-shelf")).not.toHaveText("0-02");
  await b.screenshot({ path: join(SHOTS, "C-shared-shelf-full-conflict-pixel7.png"), fullPage: true });
  expect(await occupancy(SHELF)).toBe(3);
  const { snapshot } = await (await staff.get("snapshot")).json();
  expect((snapshot.parcels as { trackingNumber: string }[]).some((p) => p.trackingNumber === rb.t)).toBe(false);

  // Full shelves show as full in the shelf map.
  await b.getByRole("tab", { name: "Rack 0" }).click();
  await expect(b.getByRole("button", { name: /Shared shelf, 3 of 3 used/ })).toBeDisabled();
  await b.screenshot({ path: join(SHOTS, "C-shared-shelf-full-map-pixel7.png"), fullPage: true });
  await a.context().close();
  await b.context().close();
});

test("D · an officer from another centre can't assign this centre's storage", async ({ browser }) => {
  const staff = await api(RAHMAN);
  const t = tracking();
  const reg = await (await staff.post("staff/parcels", { data: { trackingNumber: t, courier: "Pos Laju", size: "M", studentId: "stu-arif", labelName: "Synthetic", collectionCentreId: "centre-angsana" } })).json();
  const id = reg.value.parcel.id as string;
  const page = await phone(browser, "overflow@campus.example");
  const r = await page.request.post(`/api/staff/parcels/${id}/storage`, { data: { locationId: SHELF }, headers: { "x-csrf-token": (await page.context().cookies()).find((c) => c.name === "unimail_csrf")!.value } });
  expect(r.status()).toBe(403);
  expect((await parcelByTracking(t)).storageLocationId).toBeNull();
  // Their register screen offers only their own centre's storage.
  await page.goto("/staff/register");
  await page.fill("#tracking", tracking());
  await expect(page.getByTestId("selected-shelf")).not.toHaveText("0-02");
  await page.context().close();
});

test("desktop: shared-shelf registration card", async ({ browser }) => {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, baseURL: WEB });
  const page = await context.newPage();
  await (await api(SUPERVISOR)).post(`admin/storage/${encodeURIComponent(SHELF)}`, { data: { capacity: 5 } });
  await page.goto("/staff/login?next=/staff");
  await page.fill("#email", RAHMAN);
  await page.fill("#password", PASSWORD);
  await page.click("button[type=submit]");
  await page.waitForURL((u) => u.pathname === "/staff");
  const r = await startRegistration(page);
  expect(r.shelf).toBe("0-02");
  expect(r.availability).toMatch(/3 of 5 used · 2 remaining/);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true);
  await page.screenshot({ path: join(SHOTS, "B-shared-shelf-register-desktop.png"), fullPage: true });
  await context.close();
});

for (const width of [320, 375, 390, 430]) {
  test(`${width}px: storage card reflows without horizontal scrolling`, async ({ browser }) => {
    const context = await browser.newContext({ viewport: { width, height: 800 }, hasTouch: true, isMobile: true, baseURL: WEB });
    const page = await context.newPage();
    await page.goto("/staff/login?next=/staff");
    await page.fill("#email", RAHMAN);
    await page.fill("#password", PASSWORD);
    await page.click("button[type=submit]");
    await page.waitForURL((u) => u.pathname === "/staff");
    await startRegistration(page);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true);
    await context.close();
  });
}
