import { chromium, devices, expect, request, test, type Browser, type BrowserContext, type Page } from "@playwright/test";
import { mkdirSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { localOnly } from "../playwright.shared";
import { writeBarcodeVideo, writeQrVideo } from "./fake-camera";

/**
 * Phone-first staff workflows against the real API (fresh database).
 * Taps on each happy path are counted so the report can quote them.
 */

const WEB = "http://localhost:3300";
const API = "http://127.0.0.1:4002/api";
const STAFF = "rahman@campus.example";
const PASSWORD = "unimail-demo";
const SHOTS = join(__dirname, "..", "test-results", "staff-mobile");
mkdirSync(SHOTS, { recursive: true });

/** iPhone 13 viewport, touch and user agent, run in the Chromium project. */
const phone = (({ defaultBrowserType: _browser, ...rest }) => (void _browser, rest))(devices["iPhone 13"]);

let uid = 0;
const tracking = (prefix = "MOB") => `${prefix}${Date.now().toString().slice(-8)}${uid++}`;

async function signIn(page: Page, next = "/staff") {
  await page.goto(`/staff/login?next=${next}`);
  await page.fill("#email", STAFF);
  await page.fill("#password", PASSWORD);
  await page.click("button[type=submit]");
  await page.waitForURL((u) => u.pathname === next);
}

const tabs = (page: Page) => page.getByRole("navigation", { name: "Staff tasks" });
const noOverflow = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1);

async function studentCode(parcelId: string) {
  const ctx = await request.newContext({ baseURL: `${API}/` });
  const { token } = await (await ctx.post("auth/login", { data: { email: "2023456789@student.campus.example", password: PASSWORD } })).json();
  const snap = await (await ctx.get("snapshot", { headers: { authorization: `Bearer ${token}` } })).json();
  return snap.snapshot.credentials.find((c: { parcelId: string; revokedAt?: string; redeemedAt?: string }) => c.parcelId === parcelId && !c.revokedAt && !c.redeemedAt).code as string;
}

test.describe("phone (390px)", () => {
  test.use(phone);

  test("register → process → ready → pickup → handover, entirely on a phone", async ({ page, context }) => {
    let taps = 0;
    const tap = async (l: ReturnType<Page["getByRole"]>) => {
      taps++;
      await l.click();
    };
    await signIn(page);
    await expect(page.locator("aside")).toBeHidden(); // no desktop sidebar on phones
    await expect(tabs(page)).toBeVisible();
    await page.screenshot({ path: join(SHOTS, "today-390.png"), fullPage: true });

    // --- Register (manual entry path; camera path covered separately)
    const t = tracking("SPXMY");
    await tap(tabs(page).getByRole("link", { name: "Add" }));
    await page.fill("#tracking", t);
    await expect(page.getByLabel("Courier")).toHaveValue("Shopee Express"); // detected from tracking
    await page.fill("#label-id", "2023456789"); // the ID printed on the label identifies the student
    await expect(page.locator('[data-match="verified"]')).toContainText("Nur Aina Sofea");
    const shelf = (await page.getByTestId("selected-shelf").textContent())!.trim();
    expect(shelf).toMatch(/^[A-Z]-\d{2}-\d{2}$/); // best shelf preselected
    await page.screenshot({ path: join(SHOTS, "register-390.png"), fullPage: true });
    await tap(page.getByRole("button", { name: "Register & Notify" }));
    await expect(page.getByText("Saved · Nur Aina Sofea binti Azman")).toBeVisible();
    await expect(page.getByText(`${t} · ${shelf}`)).toBeVisible();
    await expect(page.locator("#tracking")).toHaveValue(""); // ready for the next parcel
    const registerTaps = taps;

    // --- Process and mark ready
    await tap(page.getByRole("link", { name: "Open", exact: true }));
    await page.waitForURL(/\/staff\/parcels\?id=/);
    await tap(page.getByRole("button", { name: "Start processing" }));
    await expect(page.getByText("Processing started")).toBeVisible();
    for (const l of ["Recipient matches the label", "Shelf location is correct", "Parcel is on the shelf"]) {
      taps++;
      await page.getByText(l, { exact: true }).click();
    }
    await tap(page.getByRole("button", { name: /Mark ready/ }));
    await expect(page.getByText(/Pickup code UM-••••-/).first()).toBeVisible();
    const parcelId = new URL(page.url()).searchParams.get("id")!;
    const code = await studentCode(parcelId);

    // --- Pickup
    taps = 0;
    await tap(tabs(page).getByRole("link", { name: "Pickup" }));
    await page.screenshot({ path: join(SHOTS, "pickup-390.png"), fullPage: true });
    await page.fill("#manual", code);
    await tap(page.getByRole("button", { name: "Verify" }));
    await expect(page.getByTestId("pickup-shelf")).toHaveText(shelf);
    await expect(page.getByText("Nur Aina Sofea binti Azman").first()).toBeVisible();
    await page.screenshot({ path: join(SHOTS, "pickup-verified-390.png"), fullPage: true });
    taps++;
    await page.getByText("I checked the student ID card matches").click();

    // Offline: confirmation is blocked, nothing is pretended to be saved
    await context.setOffline(true);
    await expect(page.getByRole("button", { name: "Offline — can't confirm" })).toBeDisabled();
    await expect(page.getByText(/You're offline/).first()).toBeVisible();
    await context.setOffline(false);

    await tap(page.getByRole("button", { name: "Confirm handover" }));
    await expect(page.getByRole("heading", { name: "Handover complete" })).toBeVisible();
    const pickupTaps = taps;
    await tap(page.getByRole("button", { name: "Scan next student" }));
    await expect(page.locator("#manual")).toHaveValue("");

    console.log(`TAPS register=${registerTaps} pickup=${pickupTaps}`);
    expect(await noOverflow(page)).toBe(true);
  });

  test("duplicate tracking is caught before saving", async ({ page }) => {
    await signIn(page, "/staff/register");
    await page.fill("#tracking", "MY123456789");
    await expect(page.getByText("Already registered")).toBeVisible();
    await expect(page.getByRole("button", { name: "Save & scan next" })).toBeDisabled();
  });

  test("shelf override and long values stay on screen", async ({ page }) => {
    await signIn(page, "/staff/register");
    const long = `LONG${"X".repeat(30)}${uid++}`.slice(0, 40);
    await page.fill("#tracking", long);
    await page.getByLabel("Courier").selectOption("Other");
    await page.fill("#label", "Nurul Ain Syafiqah binti Mohd Kamarulzaman Al-Haj Abdullah");
    const options = page.getByRole("radiogroup", { name: "Shelves" }).getByRole("radio");
    const second = (await options.nth(1).textContent())!.match(/[A-Z]-\d{2}-\d{2}/)![0];
    await options.nth(1).click();
    await expect(page.getByTestId("selected-shelf")).toHaveText(second);
    await expect(page.locator('[data-match="unknown"]')).toBeVisible();
    await page.getByRole("button", { name: "Save & scan next" }).click();
    await expect(page.getByText("Saved to Exceptions", { exact: true })).toBeVisible();
    await expect(page.getByText(`${long} · ${second}`)).toBeVisible();
    expect(await noOverflow(page)).toBe(true);
    await page.getByRole("link", { name: "Open", exact: true }).click();
    expect(await noOverflow(page)).toBe(true);
  });

  test("keyboard open: tab bar steps aside and Register stays reachable", async ({ page }) => {
    await signIn(page, "/staff/register");
    await page.focus("#tracking");
    await expect(tabs(page)).toBeHidden();
    await expect(page.getByRole("button", { name: "Save & scan next" })).toBeInViewport();
    await page.locator("h1").click();
    await expect(tabs(page)).toBeVisible();
  });

  test("slow connection: one tap, one request, clear saving state", async ({ page }) => {
    await signIn(page, "/staff/register");
    let posts = 0;
    await page.route("**/api/staff/parcels", async (route) => {
      if (route.request().method() === "POST") {
        posts++;
        await new Promise((r) => setTimeout(r, 1500));
      }
      await route.continue();
    });
    await page.fill("#tracking", tracking("SLOW"));
    await page.getByLabel("Courier").selectOption("Other");
    await page.fill("#label", "Slow Network Test");
    const button = page.getByRole("button", { name: "Save & scan next" });
    await button.click();
    await expect(page.getByRole("button", { name: "Saving…" })).toBeDisabled();
    await page.getByRole("button", { name: "Saving…" }).click({ force: true }).catch(() => {});
    await expect(page.getByText("Saved to Exceptions", { exact: true })).toBeVisible();
    expect(posts).toBe(1);
  });

  test("camera permission denied falls back to typing", async ({ page }) => {
    await page.addInitScript(() => {
      Object.defineProperty(navigator, "mediaDevices", { configurable: true, value: { getUserMedia: () => Promise.reject(new DOMException("denied", "NotAllowedError")), enumerateDevices: async () => [] } });
    });
    await signIn(page, "/staff/register");
    await page.getByRole("button", { name: "Scan barcode" }).click();
    await expect(page.getByText("Camera access is blocked")).toBeVisible();
    await page.fill("#tracking", "TYPEDFALLBACK1");
    await expect(page.locator("#tracking")).toHaveValue("TYPEDFALLBACK1");
    await expect(page.getByRole("button", { name: "Try camera again" })).toBeVisible();
  });

  test("account menu reaches records and signs out", async ({ page }) => {
    await signIn(page);
    const menu = page.getByRole("button", { name: "Account and more" });
    await menu.click();
    await page.getByRole("dialog", { name: "More staff tools" }).getByRole("link", { name: "Collection history" }).click();
    await page.waitForURL(/\/staff\/collections/);
    await menu.click();
    await page.getByRole("dialog", { name: "More staff tools" }).getByRole("link", { name: "Activity" }).click();
    await page.waitForURL(/\/staff\/activity/);
    await menu.click();
    await page.getByRole("dialog", { name: "More staff tools" }).getByRole("button", { name: "Sign out" }).click();
    await page.waitForURL(/\/staff\/login/);
  });

  test("Today rows open the exact parcel", async ({ page }) => {
    await signIn(page);
    const row = page.locator(`section[aria-labelledby^=today-] a[href*="parcels?id="]`).first();
    const tn = (await row.locator(".font-mono").first().textContent())!.trim();
    await row.click();
    await page.waitForURL(/\/staff\/parcels\?id=/);
    await expect(page.getByRole("heading", { name: tn })).toBeVisible();
  });
});

/**
 * Queue rows while live data arrives. The server queue is delayed so its response lands exactly
 * while a row is being activated; rows must stay the same DOM nodes and open the exact parcel.
 */
test.describe("Queue navigation during live refresh", () => {
  const VIEWPORTS = [
    { name: "Pixel 7", use: (({ defaultBrowserType: _b, ...rest }) => (void _b, rest))(devices["Pixel 7"]), touch: true, expect: { width: 412, height: 839 } },
    { name: "desktop", use: { viewport: { width: 1440, height: 900 } }, touch: false, expect: { width: 1440, height: 900 } },
  ];

  /** Holds every /staff/queue/* response until `release()` — the next refresh then lands on demand. */
  async function gateQueue(page: Page) {
    let open: () => void = () => undefined;
    let gate = new Promise<void>((r) => (open = r));
    await page.route("**/api/staff/queue/**", async (route) => {
      // Keep the delayed payload independent of the page route. A route.fetch()
      // APIResponse may be disposed when a held request is overtaken by navigation.
      const api = await request.newContext();
      try {
        const response = await api.get(route.request().url(), { headers: route.request().headers() });
        const [body, headers] = await Promise.all([response.body(), response.headers()]);
        const status = response.status();
        await gate;
        await route.fulfill({ status, headers, body });
      } finally {
        await api.dispose();
      }
    });
    return {
      release: () => open(),
      rearm: () => {
        gate = new Promise<void>((r) => (open = r));
      },
    };
  }

  const refreshed = (page: Page) => page.waitForResponse((r) => r.url().includes("/api/staff/queue/summary"));
  /** Triggers the app's own live refresh (as reconnecting does). */
  const liveRefresh = (page: Page) => page.evaluate(() => window.dispatchEvent(new Event("online")));

  for (const vp of VIEWPORTS) {
    test(`${vp.name}: rows survive refreshes and open the exact parcel (mouse, touch, keyboard)`, async ({ browser }) => {
      const context = await browser.newContext({ ...vp.use, baseURL: WEB });
      const page = await context.newPage();
      const gate = await gateQueue(page);
      await signIn(page);
      // Actual browser viewport on the app page (not just the project/device name).
      expect(await page.evaluate(() => ({ width: innerWidth, height: innerHeight }))).toEqual(vp.expect);
      const sections = page.locator("section[aria-labelledby^=today-]");
      await expect(sections.first()).toBeVisible();
      const categories = await sections.evaluateAll((els) => els.map((e) => e.getAttribute("aria-labelledby")!));
      expect(categories.length).toBeGreaterThan(1);

      const methods = ["mouse", "keyboard", "touch"] as const;
      for (const [i, labelId] of categories.entries()) {
        const method = methods[i % methods.length];
        if (method === "touch" && !vp.touch) continue;
        const row = page.locator(`section[aria-labelledby="${labelId}"] a[href*="parcels?id="]`).first();
        const id = new URL((await row.getAttribute("href"))!, WEB).searchParams.get("id")!;
        const tn = (await row.locator(".font-mono").first().textContent())!.trim();

        // The same row element must survive a live refresh (no remount, same target).
        await row.evaluate((el) => ((el as HTMLElement).dataset.probe = "kept"));
        const done = refreshed(page);
        gate.release();
        await liveRefresh(page);
        await done;
        await expect(page.locator(`a[data-probe="kept"][href*="id=${encodeURIComponent(id)}"]`)).toHaveCount(1);

        // Activate while the next refresh is held, then let it land mid-navigation.
        gate.rearm();
        await liveRefresh(page);
        if (method === "mouse") await row.click({ noWaitAfter: true });
        else if (method === "touch") await row.tap({ noWaitAfter: true });
        else {
          await row.focus();
          await page.keyboard.press("Enter");
        }
        gate.release();
        await page.waitForURL((u) => u.pathname === "/staff/parcels" && u.searchParams.get("id") === id);
        await expect(page.getByRole("heading", { name: tn })).toBeVisible();
        gate.rearm();
        await page.goBack();
        await expect(sections.first()).toBeVisible();
        gate.release();
      }
      await context.close();
    });
  }

  test("counts match the server queue and another centre sees none of these parcels", async ({ browser }) => {
    const ctx = await request.newContext({ baseURL: `${API}/` });
    const { token } = await (await ctx.post("auth/login", { data: { email: STAFF, password: PASSWORD } })).json();
    const summary = await (await ctx.get("staff/queue/summary", { headers: { authorization: `Bearer ${token}` } })).json();
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, baseURL: WEB });
    const page = await context.newPage();
    await signIn(page);
    await page.waitForResponse((r) => r.url().includes("/api/staff/queue/summary"));
    const tabsList = page.getByRole("tablist", { name: "Filter today's work" });
    await expect(tabsList.getByRole("tab", { name: `All: ${summary.counts.attention}` })).toBeVisible();
    await expect(tabsList.getByRole("tab", { name: `Exceptions: ${summary.counts.matching + summary.counts.hold}` })).toBeVisible();
    await expect(tabsList.getByRole("tab", { name: `Processing: ${summary.counts.processing + summary.counts.verify}` })).toBeVisible();
    await expect(tabsList.getByRole("tab", { name: `Ready: ${summary.counts.ready}` })).toBeVisible();
    const angsana = await page.locator("section[aria-labelledby^=today-] a[href*=\"parcels?id=\"]").evaluateAll((els) => els.map((e) => new URL((e as HTMLAnchorElement).href).searchParams.get("id")));
    await context.close();

    // An officer at another centre: their server queue contains none of these parcels.
    const other = await request.newContext({ baseURL: `${API}/` });
    const login = await (await other.post("auth/login", { data: { email: "overflow@campus.example", password: PASSWORD } })).json();
    const auth = { authorization: `Bearer ${login.token}` };
    const otherIds: string[] = [];
    for (const c of ["match", "hold", "processing", "verify", "ready", "overdue"]) {
      const pageRes = await (await other.get(`staff/queue/tasks?category=${c}&limit=50`, { headers: auth })).json();
      otherIds.push(...pageRes.items.map((t: { id: string }) => t.id));
    }
    expect(angsana.length).toBeGreaterThan(0);
    expect(otherIds.filter((id) => angsana.includes(id))).toEqual([]);
  });
});

test.describe("real camera decoding (Chromium fake camera)", () => {
  // Known intermittent failure (~1 in 7 runs) seen only against the Next dev server: decode and
  // server verification succeed, then the page resets. One retry; investigate if it ever fails twice.
  test.describe.configure({ retries: 1 });
  let dir: string;
  test.beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), "unimail-cam-"));
  });

  async function cameraPhone(video: string): Promise<{ browser: Browser; context: BrowserContext; page: Page }> {
    const browser = await chromium.launch({ args: [...localOnly.args, "--use-fake-ui-for-media-stream", "--use-fake-device-for-media-stream", `--use-file-for-fake-video-capture=${video}`] });
    const context = await browser.newContext({ ...phone, baseURL: WEB, permissions: ["camera"] });
    return { browser, context, page: await context.newPage() };
  }

  test("courier barcode fills the tracking number", async () => {
    const t = `SPXMY${Date.now().toString().slice(-9)}`;
    const video = join(dir, "barcode.y4m");
    writeBarcodeVideo(video, t);
    const { browser, page } = await cameraPhone(video);
    try {
      await signIn(page, "/staff/register");
      await page.getByRole("button", { name: "Scan barcode" }).click();
      await expect(page.locator("#tracking")).toHaveValue(t, { timeout: 15_000 });
      await expect(page.getByText(`Scanned ${t}`)).toBeVisible();
      await expect(page.getByLabel("Courier")).toHaveValue("Shopee Express");
      await expect(page.getByLabel("Camera preview")).toBeHidden(); // camera stopped after one read
    } finally {
      await browser.close();
    }
  });

  test("student pickup QR opens the verification screen", async () => {
    // Make a parcel ready through the API, then present its QR to the camera.
    const api = await request.newContext({ baseURL: `${API}/` });
    const { token } = await (await api.post("auth/login", { data: { email: STAFF, password: PASSWORD } })).json();
    const h = { authorization: `Bearer ${token}` };
    const reg = await (await api.post("staff/parcels", { headers: h, data: { trackingNumber: tracking("QRCAM"), courier: "Pos Laju", size: "S", studentId: "stu-aina", labelName: "Aina", collectionCentreId: "centre-angsana" } })).json();
    const id = reg.value.parcel.id;
    const free = reg.snapshot.locations.find((l: { collectionCentreId: string; parcelId: string | null; size: string }) => l.collectionCentreId === "centre-angsana" && !l.parcelId);
    await api.post(`staff/parcels/${id}/storage`, { headers: h, data: { locationId: free.id } });
    await api.post(`staff/parcels/${id}/processing`, { headers: h });
    await api.post(`staff/parcels/${id}/ready`, { headers: h, data: { studentConfirmed: true, locationConfirmed: true, physicallyPresent: true } });
    const code = await studentCode(id);

    const video = join(dir, "qr.y4m");
    writeQrVideo(video, `UNIMAIL-DEMO-PICKUP:${code}`);
    const { browser, page } = await cameraPhone(video);
    try {
      await signIn(page, "/staff/scan");
      // Permission is already granted, so the scanner starts by itself.
      await expect(page.getByText("Valid pickup code")).toBeVisible({ timeout: 15_000 });
      await expect(page.getByRole("button", { name: "Confirm handover" })).toBeDisabled(); // never auto-collects
      await expect(page.getByLabel("Camera preview")).toBeHidden();
    } finally {
      await browser.close();
    }
  });
});

test.describe("layout at every width", () => {
  const widths = [320, 360, 375, 390, 430, 768, 1024, 1440];
  const pages = ["", "/register", "/scan", "/parcels", "/collections", "/activity", "/import"];

  for (const width of widths) {
    test(`${width}px: no horizontal overflow; correct navigation`, async ({ browser }) => {
      const context = await browser.newContext({ viewport: { width, height: 860 }, hasTouch: width < 1024, isMobile: width < 768 });
      const page = await context.newPage();
      await signIn(page);
      for (const path of pages) {
        await page.goto(`/staff${path}`);
        await expect(page.locator("main h1")).toBeVisible();
        expect(await noOverflow(page), `${width}px /staff${path}`).toBe(true);
        if (width >= 1024) {
          await expect(page.locator("aside")).toBeVisible();
          await expect(tabs(page)).toBeHidden();
        } else {
          await expect(tabs(page)).toBeVisible();
          for (const link of await tabs(page).getByRole("link").all()) {
            const box = (await link.boundingBox())!;
            expect(box.height).toBeGreaterThanOrEqual(44);
          }
        }
        if (width === 390 || width === 1440) await page.screenshot({ path: join(SHOTS, `${path.slice(1) || "today"}-${width}.png`), fullPage: true });
      }
      await context.close();
    });
  }
});
