import { expect, test, type APIRequestContext, type Browser, type BrowserContext, type Page } from "@playwright/test";

/**
 * Live sync and isolation in real Chromium: two students in separate browser contexts, two tabs for
 * one student, offline/reconnect, idle request volume, sign-out then a different student on the same
 * browser, and a session revoked from another tab. Runs in the registration harness
 * (scripts/postgres-registration-browser-test.sh) after postgres-registration.spec.ts.
 */

const API = `http://127.0.0.1:${process.env.STAGING_PORT}/api`;
const IDP = `http://127.0.0.1:${process.env.IDP_PORT}`;
const TENANT = "11111111-2222-3333-4444-555555555555";
const X = { sub: "entra-oid-sync-x", upn: "2024200001@members.example.edu", name: "Xena Sync" };
const Y = { sub: "entra-oid-sync-y", upn: "2024200002@members.example.edu", name: "Yusuf Sync" };

async function staffToken(request: APIRequestContext) {
  const res = await request.post(`${API}/auth/login`, { data: { email: "counter@staff.example.edu", password: "synthetic-pass" } });
  return { authorization: `Bearer ${(await res.json()).token}` };
}
async function studentId(request: APIRequestContext, staff: Record<string, string>, number: string) {
  return ((await (await request.get(`${API}/staff/students?q=${number}`, { headers: staff })).json()) as { id: string }[])[0].id;
}
/** University sign-in (synthetic provider) and, on first sign-in, onboarding through the UI. */
async function signIn(page: Page, request: APIRequestContext, who: typeof X) {
  await request.post(`${IDP}/__as`, { data: { tid: TENANT, ...who } });
  await page.goto("/student/login");
  await page.getByRole("link", { name: /sign in with your university account/i }).click();
  await page.waitForURL(/\/student(\/onboarding)?$/);
  if (page.url().endsWith("/onboarding")) {
    await page.getByLabel("Campus").selectOption("c");
    await page.getByRole("button", { name: /continue to my parcels/i }).click();
    await page.waitForURL(/\/student$/);
  }
}
async function newStudent(browser: Browser, request: APIRequestContext, who: typeof X): Promise<{ context: BrowserContext; page: Page }> {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const page = await context.newPage();
  await signIn(page, request, who);
  return { context, page };
}
const register = async (request: APIRequestContext, staff: Record<string, string>, tracking: string, sid: string) => {
  const [{ studentNumber }] = ((await (await request.get(`${API}/staff/students?q=20242000`, { headers: staff })).json()) as { id: string; studentNumber: string }[]).filter((x) => x.id === sid);
  const r = await request.post(`${API}/staff/parcels`, { headers: staff, data: { trackingNumber: tracking, courier: "Synthetic", sizeClass: "M", labelName: "Sync", studentId: sid, recipientEvidence: { method: "student_id_on_label", labelIdentifier: studentNumber } } });
  expect(r.ok(), await r.text()).toBe(true);
  return (await r.json()).value.parcel.id as string;
};

test("two students, two tabs, offline and reconnect: updates arrive within seconds and never cross accounts", async ({ browser, request }) => {
  const staff = await staffToken(request);
  const x = await newStudent(browser, request, X);
  const y = await newStudent(browser, request, Y);
  const x2 = await x.context.newPage();
  await x2.goto("/student");
  const [xid, yid] = [await studentId(request, staff, "2024200001"), await studentId(request, staff, "2024200002")];

  await test.step("a new parcel appears in both of X's tabs, and never for Y", async () => {
    const started = Date.now();
    const id = await register(request, staff, "SYNC-X-1", xid);
    await expect(x.page.locator("body")).toContainText("SYNC-X-1", { timeout: 15_000 });
    await expect(x2.locator("body")).toContainText("SYNC-X-1", { timeout: 15_000 });
    test.info().annotations.push({ type: "latency", description: `new parcel visible after ${((Date.now() - started) / 1000).toFixed(1)} s` });
    await register(request, staff, "SYNC-Y-1", yid);
    await expect(y.page.locator("body")).toContainText("SYNC-Y-1", { timeout: 15_000 });
    await x.page.waitForTimeout(6_000);
    for (const p of [x.page, x2]) await expect(p.locator("body")).not.toContainText("SYNC-Y-1");
    await expect(y.page.locator("body")).not.toContainText("SYNC-X-1");

    // Status change (Mark ready) shows up without a reload.
    for (const [path, data] of [["storage", { locationId: "loc-1" }], ["processing", undefined]] as const) expect((await request.post(`${API}/staff/parcels/${id}/${path}`, { headers: staff, data })).ok()).toBe(true);
    expect((await request.post(`${API}/staff/parcels/${id}/ready`, { headers: staff, data: { studentConfirmed: true, locationConfirmed: true, physicallyPresent: true } })).ok()).toBe(true);
    await expect(x.page.getByRole("button", { name: /show pickup qr/i }).first()).toBeVisible({ timeout: 15_000 });
  });

  await test.step("idle tabs check the cheap change marker, not the full snapshot", async () => {
    const counts = { snapshot: 0, version: 0 };
    const listen = (req: { url(): string }) => { if (req.url().includes("/api/snapshot")) counts.snapshot++; if (req.url().includes("/api/sync/version")) counts.version++; };
    // Both of X's tabs: they coordinate over BroadcastChannel, so either may do the checking.
    for (const p of [x.page, x2]) p.on("request", listen);
    await x.page.waitForTimeout(16_000);
    for (const p of [x.page, x2]) p.off("request", listen);
    test.info().annotations.push({ type: "idle requests (16 s, two tabs)", description: JSON.stringify(counts) });
    expect(counts.version).toBeGreaterThanOrEqual(2);
    expect(counts.snapshot).toBeLessThanOrEqual(2);
  });

  await test.step("offline, then reconnect: changes made meanwhile appear", async () => {
    await x.context.setOffline(true);
    await register(request, staff, "SYNC-X-OFFLINE", xid);
    await x.page.waitForTimeout(6_000);
    await expect(x.page.locator("body")).not.toContainText("SYNC-X-OFFLINE");
    await x.context.setOffline(false);
    await expect(x.page.locator("body")).toContainText("SYNC-X-OFFLINE", { timeout: 15_000 });
  });

  await x.context.close();
  await y.context.close();
});

test("sign-out then another student on the same browser sees none of the first student's data; revoked sessions stop", async ({ browser, request }) => {
  const staff = await staffToken(request);
  await register(request, staff, "SYNC-X-PRIVATE", await studentId(request, staff, "2024200001"));
  const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const page = await context.newPage();
  await signIn(page, request, X);
  await expect(page.locator("body")).toContainText("SYNC-X-PRIVATE", { timeout: 15_000 });

  await test.step("sign out, then Y signs in on the same browser", async () => {
    const csrf = decodeURIComponent((await context.cookies()).find((c) => c.name === "unimail_csrf")?.value ?? "");
    expect((await page.request.post("/api/auth/logout", { headers: { "x-csrf-token": csrf } })).ok()).toBe(true);
    await page.goto("/student");
    await expect(page.locator("body")).not.toContainText("SYNC-X-PRIVATE");
    const seen: string[] = [];
    page.on("framenavigated", async () => { try { seen.push(await page.locator("body").innerText()); } catch { /* navigating */ } });
    await signIn(page, request, Y);
    await expect(page.locator("body")).toContainText(/SYNC-Y-1|no parcels yet/i, { timeout: 15_000 });
    seen.push(await page.locator("body").innerText());
    expect(seen.join("\n")).not.toContain("SYNC-X");
    expect(await page.evaluate(() => JSON.stringify({ ...localStorage }))).not.toContain("SYNC-X");
  });

  await test.step("a session revoked in another tab stops the first tab within one sync cycle", async () => {
    const other = await context.newPage();
    await other.goto("/student");
    const csrf = decodeURIComponent((await context.cookies()).find((c) => c.name === "unimail_csrf")?.value ?? "");
    expect((await other.request.post("/api/auth/logout", { headers: { "x-csrf-token": csrf } })).ok()).toBe(true);
    await expect(page.locator("body")).toContainText(/sign in|session/i, { timeout: 15_000 });
    await expect(page.locator("body")).not.toContainText("SYNC-Y-1");
  });
  await context.close();
});

test("account and parcel screens fit 320 px, 390 px and desktop without horizontal scrolling", async ({ browser, request }) => {
  const fits = async (page: Page, label: string) => {
    for (const [width, height] of [[320, 740], [390, 844], [1280, 900]] as const) {
      await page.setViewportSize({ width, height });
      await page.waitForTimeout(150);
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
      expect(overflow, `${label} at ${width}px overflows by ${overflow}px`).toBeLessThanOrEqual(0);
      await page.screenshot({ path: `review-artifacts/layout-${label}-${width}.png`, fullPage: true, animations: "disabled" });
    }
  };
  const anon = await browser.newContext();
  const a = await anon.newPage();
  for (const [path, label] of [["/register", "register"], ["/register/verify?token=invalid-token-for-layout-check", "register-verify-error"], ["/student/login", "student-login"], ["/staff/login", "staff-login"]] as const) {
    await a.goto(path);
    await expect(a.getByRole("heading").first()).toBeVisible();
    await fits(a, label);
  }
  await anon.close();

  const student = await browser.newContext();
  const s = await student.newPage();
  await signIn(s, request, X);
  await expect(s.locator("body")).toContainText(/SYNC-X|no parcels yet/i, { timeout: 15_000 });
  await fits(s, "student-dashboard");
  await student.close();

  const admin = await browser.newContext();
  const d = await admin.newPage();
  await d.goto("/staff/login");
  await d.getByLabel(/university email/i).fill("admin@staff.example.edu");
  await d.getByRole("textbox", { name: "Mail2Go password" }).fill("synthetic-pass");
  await d.getByRole("button", { name: "Sign in with password" }).click();
  await d.waitForURL(/\/staff$/);
  await fits(d, "staff-dashboard");
  await d.goto("/staff/admin/access");
  await expect(d.getByRole("heading", { name: /staff access requests/i })).toBeVisible();
  await fits(d, "staff-access");
  await admin.close();
});
