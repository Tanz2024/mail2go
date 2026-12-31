import { expect, request, test, type APIRequestContext, type BrowserContext, type Page } from "@playwright/test";

/**
 * Live parcel updates on /student against the real API. Staff changes are made
 * through the API so each test controls exactly what changes; Playwright's
 * clock fast-forwards the 30 s poll without waiting in real time.
 */

const API = "http://127.0.0.1:4002/api";
const PASSWORD = "unimail-demo";
const AINA = "2023456789@student.campus.example";
const POLL = 30_000;

async function apiAs(email: string) {
  const ctx = await request.newContext({ baseURL: `${API}/` });
  const res = await ctx.post("auth/login", { data: { email, password: PASSWORD } });
  const { token, snapshot } = await res.json();
  const authed = await request.newContext({ baseURL: `${API}/`, extraHTTPHeaders: { authorization: `Bearer ${token}` } });
  return { api: authed, snapshot };
}

let seq = 0;
/** Registers, shelves and starts processing a fresh parcel for Aina; returns its tracking number and id. */
async function processingParcel(staff: APIRequestContext) {
  const tracking = `LIVE${Date.now().toString().slice(-7)}${seq++}`;
  const reg = await (await staff.post("staff/parcels", { data: { trackingNumber: tracking, courier: "Ninja Van", size: "S", studentId: "stu-aina", labelName: "Aina", collectionCentreId: "centre-angsana" } })).json();
  const id: string = reg.value.parcel.id;
  const free = reg.snapshot.locations.find((l: { collectionCentreId: string; parcelId: string | null }) => l.collectionCentreId === "centre-angsana" && !l.parcelId);
  await staff.post(`staff/parcels/${id}/storage`, { data: { locationId: free.id } });
  await staff.post(`staff/parcels/${id}/processing`);
  return { tracking, id };
}

const markReady = (staff: APIRequestContext, id: string) =>
  staff.post(`staff/parcels/${id}/ready`, { data: { studentConfirmed: true, locationConfirmed: true, physicallyPresent: true } });

async function studentPage(context: BrowserContext, opts: { locale?: "ms" } = {}) {
  const page = await context.newPage();
  if (opts.locale) await page.addInitScript((l) => window.localStorage.setItem("unimail-locale", l), opts.locale);
  await page.clock.install();
  await page.goto("/student/login?next=/student");
  await page.fill("#email", AINA);
  await page.fill("#password", PASSWORD);
  await page.click("button[type=submit]");
  await page.waitForURL((u) => u.pathname === "/student");
  await expect(page.getByRole("heading", { name: opts.locale === "ms" ? "Bungkusan anda" : "Your parcels", exact: true })).toBeVisible();
  await expect(page.locator("main li").first()).toBeVisible();
  return page;
}

function countSnapshots(page: Page) {
  const counter = { n: 0 };
  page.on("request", (r) => {
    if (r.url().endsWith("/api/snapshot")) counter.n++;
  });
  return counter;
}

async function setHidden(page: Page, hidden: boolean) {
  await page.evaluate((h) => {
    Object.defineProperty(document, "visibilityState", { configurable: true, get: () => (h ? "hidden" : "visible") });
    document.dispatchEvent(new Event("visibilitychange"));
  }, hidden);
}

const row = (page: Page, tracking: string) => page.locator("li", { hasText: tracking });
const qrButton = (page: Page, tracking: string) => row(page, tracking).getByRole("button", { name: /Show pickup QR|Tunjuk QR pengambilan/ });

let staff: APIRequestContext;
test.beforeAll(async () => {
  staff = (await apiAs("rahman@campus.example")).api;
});

test("staff marks ready → student sees it on the next poll without reloading; collected removes the QR", async ({ context }) => {
  const { tracking, id } = await processingParcel(staff);
  const page = await studentPage(context);
  // In-progress UI state that a refresh must not reset.
  await page.fill("#student-tracking", "MY123");

  await markReady(staff, id);
  await page.clock.runFor(POLL + 1000);
  await expect(row(page, tracking).getByText("Ready for pickup")).toBeVisible();
  await expect(qrButton(page, tracking)).toBeVisible();
  await expect(page.locator("#student-tracking")).toHaveValue("MY123");
  // New notification bumps the unread count without opening anything or marking it read.
  // The header bell was intentionally removed; the server still creates the "ready" notification.
  const student = (await apiAs(AINA)).api;
  const notes = (await (await student.get("student/notifications")).json()) as { parcelId: string; kind: string; read: boolean }[];
  expect(notes.some((n) => n.parcelId === id && n.kind === "ready" && !n.read)).toBe(true);
  await expect(page.getByRole("dialog")).toHaveCount(0);

  // Open the QR, then staff hand the parcel over: the QR disappears on the next refresh.
  await qrButton(page, tracking).click();
  const code = (await page.getByText(/^UM-[A-Z0-9]{4}-[A-Z0-9]{4}$/).textContent())!.trim();
  await staff.post("staff/pickup/confirm", { data: { code, identityConfirmed: true, identityMethod: "student_id_card" } });
  await page.clock.runFor(POLL + 1000);
  await expect(page.getByText(code)).toHaveCount(0);
  await expect(row(page, tracking).getByText("Collected", { exact: true })).toBeVisible();
  await expect(qrButton(page, tracking)).toHaveCount(0);
});

test("hidden tab stops polling; returning refreshes immediately", async ({ context }) => {
  const { tracking, id } = await processingParcel(staff);
  const page = await studentPage(context);
  const calls = countSnapshots(page);
  await setHidden(page, true);
  await page.clock.runFor(POLL * 4);
  expect(calls.n).toBe(0);
  await markReady(staff, id);
  await setHidden(page, false);
  await expect.poll(() => calls.n).toBe(1);
  await expect(qrButton(page, tracking)).toBeVisible(); // the change made meanwhile is shown
});

test("network loss keeps the parcels on screen; reconnecting shows what changed meanwhile", async ({ context }) => {
  const { tracking, id } = await processingParcel(staff);
  const page = await studentPage(context);
  await context.setOffline(true);
  await markReady(staff, id);
  await page.clock.runFor(POLL + 1000); // a poll that can't get through
  await expect(row(page, tracking)).toBeVisible();
  await expect(qrButton(page, tracking)).toHaveCount(0);
  await context.setOffline(false);
  await expect(qrButton(page, tracking)).toBeVisible();
});

test("multiple tabs share refreshes instead of each polling", async ({ context }) => {
  const { tracking, id } = await processingParcel(staff);
  // One clock drives every page in a context, so stagger the tabs like real ones.
  const a = await studentPage(context);
  await a.clock.runFor(15_000);
  const b = await context.newPage();
  await b.goto("/student");
  await expect(b.locator("main li").first()).toBeVisible();
  const callsA = countSnapshots(a);
  const callsB = countSnapshots(b);

  // Five poll intervals, advanced in small steps so each tab's broadcast is delivered as it would be in real time.
  for (let i = 0; i < 30; i++) {
    await a.clock.runFor(5_000);
    await b.waitForTimeout(250);
  }
  // Two independently polling tabs would make ~10 requests here; sharing gives about one per interval.
  const total = callsA.n + callsB.n;
  expect(total).toBeGreaterThanOrEqual(4);
  expect(total).toBeLessThanOrEqual(6);
  // A change reaches both tabs, whichever of them fetches it.
  await markReady(staff, id);
  for (let i = 0; i < 7; i++) {
    await a.clock.runFor(5_000);
    await b.waitForTimeout(250);
  }
  await expect(qrButton(a, tracking)).toBeVisible();
  await expect(qrButton(b, tracking)).toBeVisible();
});

test("Bahasa Melayu: live changes arrive with Malay labels", async ({ context }) => {
  const { tracking, id } = await processingParcel(staff);
  const page = await studentPage(context, { locale: "ms" });
  await markReady(staff, id);
  await page.clock.runFor(POLL + 1000);
  await expect(row(page, tracking).getByRole("button", { name: "Tunjuk QR pengambilan" })).toBeVisible();
});

test("mobile width: the live dashboard has no horizontal overflow", async ({ browser }) => {
  const context = await browser.newContext({ viewport: { width: 375, height: 800 } });
  const page = await studentPage(context);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await context.close();
});

test("demo mode never polls the live API", async ({ page }) => {
  await page.clock.install();
  const calls = countSnapshots(page);
  await page.goto("/demo/student");
  await expect(page.getByRole("heading", { name: "Your parcels" })).toBeVisible();
  await page.clock.runFor(POLL * 2);
  expect(calls.n).toBe(0);
});
