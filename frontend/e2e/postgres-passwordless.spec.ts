import { readFileSync } from "node:fs";
import { expect, test, type Browser, type BrowserContext, type Page } from "@playwright/test";
import { Pool } from "pg";

/**
 * The one passwordless sign-in in real Chromium: email → six-digit code → dashboard, for students and
 * staff, then passkey (DevTools virtual authenticator) and the full parcel handover. Next.js → Nest
 * (PostgreSQL) → worker → stub Resend API. Run via scripts/postgres-passwordless-browser-test.sh.
 * Synthetic identities only; tests share state, so they run in order.
 */

test.describe.configure({ mode: "serial" });

const STUDENT = "2024888001@student.example.edu";
const INACTIVE = "2024888002@student.example.edu";
const OFFICER = "officer@example.edu";
const TRACKING = "SYNOTP0001";
const SHOTS = "review-artifacts";
const pg = new Pool({ connectionString: process.env.POSTGRES_RUNTIME_URL });
const sent = (): { to: string[]; subject: string; text: string }[] => { try { return readFileSync(process.env.MAIL_CAPTURE_FILE!, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l)); } catch { return []; } };
const codes = (to: string) => sent().filter((m) => m.to[0] === to && /code is \d{6}/.test(m.text));
async function codeFor(to: string, after: number) {
  await expect.poll(() => codes(to).length, { timeout: 20_000 }).toBeGreaterThan(after);
  return /code is (\d{6})/.exec(codes(to).at(-1)!.text)![1];
}
/** Lets the next code request through the 60-second resend interval without waiting. */
const skipCooldown = () => pg.query(`UPDATE otp_request_events SET at=at-interval '61 seconds'`);
type Device = { context: BrowserContext; page: Page };
async function device(browser: Browser, passkeys = true): Promise<Device> {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const page = await context.newPage();
  // The first-login tour is covered by its own tests.
  await page.addInitScript(() => { try { localStorage.setItem("mail2go-tour-staff", "seen"); localStorage.setItem("mail2go-tour-student", "seen"); localStorage.setItem("unimail-locale", "en"); } catch { /* ignore */ } });
  if (passkeys) {
    const cdp = await context.newCDPSession(page);
    await cdp.send("WebAuthn.enable");
    await cdp.send("WebAuthn.addVirtualAuthenticator", { options: { protocol: "ctap2", transport: "internal", hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true } });
  }
  return { context, page };
}
const noOverflow = async (page: Page) => {
  for (const width of [320, 390]) { await page.setViewportSize({ width, height: 844 }); expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true); }
};
const csrf = async (d: Device) => ({ "x-csrf-token": decodeURIComponent((await d.context.cookies()).find((c) => c.name === "unimail_csrf")?.value ?? "") });

async function requestCode(page: Page, email: string, staffId?: string, path = "/login") {
  await page.goto(path);
  await page.getByLabel(/university email address/i).fill(email);
  if (staffId) await page.getByLabel(/staff id/i).fill(staffId);
  await page.getByRole("button", { name: /continue with email otp/i }).click();
  await expect(page.getByRole("heading", { name: /check your email/i })).toBeVisible();
}

let student: Device, officer: Device;

test.beforeAll(async ({ request }) => {
  for (const p of ["/login", "/student/login", "/staff/login", "/staff/centre", "/student", "/staff", "/staff/scan", "/register"]) await request.get(p, { timeout: 180_000 });
});
test.afterAll(async () => { await student?.context.close(); await officer?.context.close(); await pg.end(); });

test("one login screen: no password, no Forgot Password, no Create Account; old pages lead to it", async ({ browser }) => {
  const { page, context } = await device(browser, false);
  await page.goto("/login");
  await expect(page.getByRole("heading", { name: /^sign in$/i })).toBeVisible();
  await expect(page.getByText(/access your mail2go account/i)).toBeVisible();
  await expect(page.getByRole("button", { name: /continue with email otp/i })).toBeVisible();
  await expect(page.getByRole("button", { name: /sign in with passkey/i })).toBeVisible();
  await expect(page.getByRole("link", { name: /continue with google/i })).toHaveCount(0);   // not configured
  await expect(page.locator("input[type=password]")).toHaveCount(0);
  await expect(page.getByText(/forgot|create (an )?account|register/i)).toHaveCount(0);
  // Staff ID appears only for a staff address.
  await expect(page.getByLabel(/staff id/i)).toHaveCount(0);
  await page.getByLabel(/university email address/i).fill(OFFICER);
  await expect(page.getByLabel(/staff id/i)).toBeVisible();
  await noOverflow(page);
  await page.screenshot({ path: `${SHOTS}/passwordless-login-320.png`, fullPage: true, animations: "disabled" });
  for (const old of ["/register", "/activate", "/id", "/id/student", "/id/staff", "/id/recover"]) {
    await page.goto(old); await expect(page).toHaveURL(/\/login$/);
  }
  await context.addInitScript(() => localStorage.setItem("unimail-locale", "ms"));
  await page.goto("/staff/login");
  // Login inherits the language selected on the previous page; it has no duplicate selector.
  await expect(page.getByRole("heading", { name: /^log masuk$/i })).toBeVisible();
  await expect(page.getByRole("button", { name: /teruskan dengan otp e-mel/i })).toBeVisible();
  await context.close();
});

test("ineligible identity: same screen and wording, but no email is sent", async ({ browser }) => {
  const { page, context } = await device(browser, false);
  const before = sent().length;
  await requestCode(page, INACTIVE);
  await expect(page.getByText(/if your details are eligible/i)).toBeVisible();
  await page.waitForTimeout(1500);
  expect(sent().length).toBe(before);
  await context.close();
});

test("student: email → code (numeric, paste submits) → offered Face ID / Touch ID → student dashboard", async ({ browser }) => {
  student = await device(browser);
  const { page } = student;
  await skipCooldown();
  const before = codes(STUDENT).length;
  await requestCode(page, STUDENT);
  const input = page.getByLabel(/verification code/i);
  await expect(input).toBeFocused();
  await expect(input).toHaveAttribute("inputmode", "numeric");
  await expect(input).toHaveAttribute("autocomplete", "one-time-code");
  await expect(page.getByText(/code expires in 4:5\d|code expires in 5:00/i)).toBeVisible();
  await expect(page.getByRole("button", { name: /resend code in \d+s/i })).toBeDisabled();
  await noOverflow(page);
  await page.screenshot({ path: `${SHOTS}/passwordless-code-390.png`, fullPage: true, animations: "disabled" });
  const code = await codeFor(STUDENT, before);
  // A wrong code first: told how many attempts are left; the field clears and keeps focus.
  await input.fill(code === "000000" ? "111111" : "000000");
  await expect(page.getByText(/4 attempts left/i)).toBeVisible();
  await expect(input).toHaveValue("");
  await input.fill(code);   // six digits submit by themselves (paste / autofill)
  await expect(page.getByRole("heading", { name: /make your next login faster with face id or touch id/i })).toBeVisible();
  await page.screenshot({ path: `${SHOTS}/passwordless-passkey-offer-390.png`, fullPage: true, animations: "disabled" });
  await page.getByRole("button", { name: /set up face id or touch id/i }).click();
  await page.waitForURL(/\/student$/);
  const passkeys = await page.request.get("/api/id/passkeys");
  expect((await passkeys.json()).value).toHaveLength(1);
});

test("student cannot open staff routes", async () => {
  const { page } = student;
  const r = await page.request.get("/api/staff/queue/summary");
  expect([401, 403]).toContain(r.status());
  await page.goto("/staff");
  await expect(page).not.toHaveURL(/\/staff$/);
  await page.goto("/student");
  await expect(page).toHaveURL(/\/student$/);
});

test("staff: email + staff ID → code → choose centre explicitly → operational dashboard at once (no approval)", async ({ browser }) => {
  officer = await device(browser, false);
  const { page } = officer;
  await skipCooldown();
  const before = codes(OFFICER).length;
  await requestCode(page, OFFICER, "stf100", "/staff/login");
  await page.getByLabel(/verification code/i).fill(await codeFor(OFFICER, before));
  await page.waitForURL(/\/staff\/centre$/);
  await expect(page.getByRole("heading", { name: /choose your collection centre/i })).toBeVisible();
  await noOverflow(page);
  await page.screenshot({ path: `${SHOTS}/passwordless-staff-centre-390.png`, fullPage: true, animations: "disabled" });
  await page.getByRole("radio", { name: /mail centre a/i }).check();
  await page.getByRole("button", { name: /^continue$/i }).click();
  await page.waitForURL(/\/staff$/);
  const q = await page.request.get("/api/staff/queue/summary");
  expect(q.status()).toBe(200);
  expect((await q.json()).centreId).toBe("cc");
  expect((await page.request.get("/api/admin/storage?centreId=cc")).status()).toBe(403);
});

test("handover: staff register and ready a parcel; the student's QR is verified and collected", async () => {
  const studentId = (await pg.query<{ id: string }>(`SELECT id FROM users WHERE email=$1`, [STUDENT])).rows[0].id;
  const h = { ...(await csrf(officer)), "content-type": "application/json" };
  const reg = await officer.page.request.post("/api/staff/parcels", { headers: h, data: { trackingNumber: TRACKING, courier: "PosLaju", size: "M", labelName: "Synthetic Student", studentId, recipientEvidence: { method: "student_id_on_label", labelIdentifier: "2024888001" }, storageLocationId: "loc-1" } });
  expect(reg.status()).toBe(201);
  const pid = (await reg.json()).value.parcel.id;
  expect((await officer.page.request.post(`/api/staff/parcels/${pid}/processing`, { headers: h, data: {} })).status()).toBe(200);
  expect((await officer.page.request.post(`/api/staff/parcels/${pid}/ready`, { headers: h, data: { studentConfirmed: true, locationConfirmed: true, physicallyPresent: true } })).status()).toBe(200);

  const s = student.page;
  const studentSnapshot = await s.request.get("/api/snapshot");
  expect(studentSnapshot.status()).toBe(200);
  const studentSnapshotBody = await studentSnapshot.json();
  expect(studentSnapshotBody.snapshot.parcels.some((parcel: { trackingNumber: string }) => parcel.trackingNumber === TRACKING)).toBe(true);
  const visibleParcel = studentSnapshotBody.snapshot.parcels.find((parcel: { trackingNumber: string }) => parcel.trackingNumber === TRACKING);
  expect(visibleParcel.studentId).toBe(studentSnapshotBody.viewer.subjectId);
  // Observe the existing live-sync loop; do not manually reload or hide a
  // session/synchronization defect behind a fresh navigation.
  await expect(s.getByRole("button", { name: new RegExp(`^${TRACKING} `) })).toBeVisible({ timeout: 40_000 });
  await s.getByRole("button", { name: /show pickup qr/i }).first().click();
  const dialog = s.getByRole("dialog");
  await expect(dialog.getByRole("heading", { name: /pickup qr/i })).toBeVisible();
  const code = ((await dialog.locator("p.font-mono").last().textContent()) ?? "").trim();

  const p = officer.page;
  const staffBeforeNavigation = await p.request.get("/api/auth/me");
  expect(staffBeforeNavigation.status()).toBe(200);
  expect((await staffBeforeNavigation.json()).role).toBe("staff");
  // Re-establish the staff route before opening the pickup scanner. This
  // keeps the staff workflow independent from the student's earlier denied
  // navigation in the other browser context.
  await p.goto("/staff");
  await expect(p).toHaveURL(/\/staff$/);
  await p.goto("/staff/scan");
  await expect(p).toHaveURL(/\/staff\/scan(#scanner)?$/);
  const staffAtPickup = await p.request.get("/api/auth/me");
  expect(staffAtPickup.status()).toBe(200);
  expect((await staffAtPickup.json()).role).toBe("staff");
  await p.getByLabel(/enter the pickup code/i).fill(code);
  await p.getByRole("button", { name: /^verify$/i }).click();
  await expect(p.getByRole("button", { name: /confirm handover/i })).toBeDisabled();   // identity check first
  await p.getByRole("checkbox", { name: /checked the student id card/i }).check();
  await p.getByRole("button", { name: /confirm handover/i }).click();
  await expect(p.getByRole("heading", { name: /handover complete/i })).toBeVisible();
  const rec = (await pg.query(`SELECT h.staff_user_id=u.id AS by_officer,h.collection_centre_id FROM handover_records h JOIN users u ON u.email=$1 WHERE h.parcel_id=$2`, [OFFICER, pid])).rows[0];
  expect(rec).toEqual({ by_officer: true, collection_centre_id: "cc" });
});

test("returning student signs in with the passkey alone — even while email codes are cooling down", async () => {
  // Same authenticator, fresh browser session.
  await student.context.clearCookies();
  const { page } = student;
  await page.goto("/login");
  // Make the cooldown precondition deterministic in the disposable database;
  // this does not affect production rate limiting or authentication behavior.
  await pg.query(`UPDATE otp_request_events SET at=now()`);
  await page.getByLabel(/university email address/i).fill(STUDENT);
  await page.getByRole("button", { name: /continue with email otp/i }).click();   // within 60 s of the last code → throttled
  await expect(page.getByText(/seconds before requesting another code|too many verification requests/i)).toBeVisible();
  await page.getByRole("button", { name: /sign in with passkey/i }).click();
  await page.waitForURL(/\/student$/);
  await expect(page.getByRole("button", { name: new RegExp(TRACKING) })).toBeVisible();
});

test("withdrawn eligibility signs the person out everywhere", async () => {
  await pg.query(`UPDATE eligible_identities SET status='revoked' WHERE email=$1`, [STUDENT]);
  const r = await student.page.request.get("/api/auth/me");
  expect(r.status()).toBe(401);
  await pg.query(`UPDATE eligible_identities SET status='active' WHERE email=$1`, [STUDENT]);
});
