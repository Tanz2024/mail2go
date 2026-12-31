import { readFileSync } from "node:fs";
import { expect, test, type APIRequestContext, type Page } from "@playwright/test";

/**
 * Verified open registration in real Chromium (390 px): Next.js → Nest (PostgreSQL) → outbox worker →
 * capture relay, with a synthetic OIDC provider that issues Entra-style tid / preferred_username claims.
 * Run via scripts/postgres-registration-browser-test.sh. Synthetic identities only.
 */

const API = `http://127.0.0.1:${process.env.STAGING_PORT}/api`;
const IDP = `http://127.0.0.1:${process.env.IDP_PORT}`;
const TENANT = "11111111-2222-3333-4444-555555555555";
const STUDENT = "2024123456@members.example.edu";
const SHOTS = "review-artifacts";

type Mail = { to: string; subject: string; text: string };
const mailbox = (): Mail[] => { try { return readFileSync(process.env.MAIL_CAPTURE_FILE!, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l)); } catch { return []; } };
const signInAs = (request: APIRequestContext, who: { sub: string; upn: string; name?: string; tid?: string }) => request.post(`${IDP}/__as`, { data: { tid: TENANT, ...who } });
const shot = (page: Page, name: string) => page.screenshot({ path: `${SHOTS}/registration-${name}-390.png`, fullPage: true, animations: "disabled" });
async function csrfHeaders(page: Page) {
  const csrf = (await page.context().cookies()).find((c) => c.name === "unimail_csrf")?.value ?? "";
  return { "x-csrf-token": decodeURIComponent(csrf), "content-type": "application/json" };
}
async function staffLogin(request: APIRequestContext, email: string) {
  const res = await request.post(`${API}/auth/login`, { data: { email, password: "synthetic-pass" } });
  expect(res.status()).toBe(200);
  return { authorization: `Bearer ${(await res.json()).token}` };
}

test.beforeAll(async ({ request }) => {
  for (const path of ["/register", "/register/verify", "/student/login", "/student/onboarding", "/student", "/login", "/login/sso", "/staff/login", "/staff", "/staff/admin/access"]) await request.get(path, { timeout: 180_000 });
});

test("student registers with the university account, onboards, receives Ready mail, collects; QR replay refused", async ({ page, request }) => {
  await test.step("1–4. new student creates an account through the university sign-in and onboards", async () => {
    await signInAs(request, { sub: "entra-oid-aina", upn: STUDENT, name: "Aina Binti Ali" });
    // The separate sign-up page is retired: first sign-in creates the account.
    await page.goto("/register");
    await page.waitForURL(/\/login$/);
    await page.goto("/student/login");
    await shot(page, "register");
    await page.getByRole("link", { name: /sign in with your university account/i }).click();
    await page.waitForURL(/\/student\/onboarding$/);
    await expect(page.getByLabel("Student ID")).toHaveValue("2024123456");
    await expect(page.getByLabel("Student ID")).toHaveAttribute("readonly", "");
    await expect(page.getByLabel("Your name")).toHaveValue("Aina Binti Ali");
    for (const width of [320, 430, 390]) { await page.setViewportSize({ width, height: 844 }); expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true); }
    await shot(page, "onboarding");
    await page.getByLabel("Campus").selectOption("c");
    await page.getByRole("button", { name: /continue to my parcels/i }).click();
    await page.waitForURL(/\/student$/);
    await expect(page.locator("body")).toContainText(/no parcels yet/i);
  });

  await test.step("5. sign out, then sign back in with the same university account (no second onboarding)", async () => {
    expect((await page.request.post("/api/auth/logout", { headers: await csrfHeaders(page) })).ok()).toBe(true);
    await page.goto("/student");
    await page.waitForURL(/\/login|\/student\/login/);
    await page.goto("/student/login");
    await page.getByRole("link", { name: /sign in with your university account/i }).click();
    await page.waitForURL(/\/student$/);
    await shot(page, "dashboard-empty");
  });

  let parcelId = "";
  const staff = await staffLogin(request, "counter@staff.example.edu");
  await test.step("6–8. staff registers a parcel; it appears for the student without a reload", async () => {
    const student = await request.get(`${API}/staff/students?q=2024123456`, { headers: staff });
    const [match] = await student.json();
    expect(match.studentNumber).toBe("2024123456");
    const reg = await request.post(`${API}/staff/parcels`, { headers: staff, data: { trackingNumber: "REGJOURNEY001", courier: "Synthetic", sizeClass: "M", labelName: "Aina Binti Ali", studentId: match.id, recipientEvidence: { method: "student_id_on_label", labelIdentifier: "2024123456" } } });
    expect(reg.ok(), await reg.text()).toBe(true);
    parcelId = (await reg.json()).value.parcel.id;
    await expect(page.locator("body")).toContainText("REGJOURNEY001", { timeout: 30_000 });
  });

  await test.step("9–10. Mark ready: status updates and exactly one Ready email reaches the verified address", async () => {
    const readyMail = () => mailbox().filter((m) => m.to === STUDENT && /ready for collection/i.test(m.subject)).length;
    const before = readyMail();
    for (const [path, data] of [["storage", { locationId: "loc-1" }], ["processing", undefined]] as const) expect((await request.post(`${API}/staff/parcels/${parcelId}/${path}`, { headers: staff, data })).ok()).toBe(true);
    expect((await request.post(`${API}/staff/parcels/${parcelId}/ready`, { headers: staff, data: { studentConfirmed: true, locationConfirmed: true, physicallyPresent: true } })).ok()).toBe(true);
    await expect.poll(readyMail, { timeout: 20_000 }).toBe(before + 1);
    await expect(page.getByRole("button", { name: /show pickup qr/i }).first()).toBeVisible({ timeout: 30_000 });
    await shot(page, "ready");
  });

  let code = "";
  await test.step("11. student opens a pickup QR", async () => {
    await page.getByRole("button", { name: /show pickup qr/i }).first().click();
    await expect(page.locator("svg").first()).toBeVisible();
    await shot(page, "qr");
    // The rendered QR encodes a credential the student session just issued; take the current one for the staff scanner.
    const res = await page.request.post(`/api/student/parcels/${parcelId}/credential`, { headers: await csrfHeaders(page), data: {} });
    expect(res.ok()).toBe(true);
    code = (await res.json()).credential.code;
  });

  await test.step("12–15. staff verifies and hands over; history shows it; the same QR is refused", async () => {
    const verify = await request.post(`${API}/staff/pickup/verify`, { headers: staff, data: { code } });
    expect(verify.ok()).toBe(true);
    expect((await request.post(`${API}/staff/pickup/confirm`, { headers: staff, data: { code, identityConfirmed: true, identityMethod: "student_id_card" } })).ok()).toBe(true);
    await expect(page.locator("body")).toContainText(/collected/i, { timeout: 30_000 });
    await shot(page, "collected");
    expect((await request.post(`${API}/staff/pickup/confirm`, { headers: staff, data: { code, identityConfirmed: true, identityMethod: "student_id_card" } })).status()).toBe(409);
  });
});

test("staff identity requests access, administrator approves, staff then reaches the dashboard", async ({ page, request }) => {
  await test.step("unapproved staff sign-in only files a request", async () => {
    await signInAs(request, { sub: "entra-oid-officer", upn: "officer@staff.example.edu", name: "Officer Om" });
    await page.goto("/staff/login");
    await page.getByRole("link", { name: /sign in with your university account/i }).click();
    await page.waitForURL(/notice=access_requested/);
    await expect(page.getByRole("main").getByRole("status")).toContainText(/access request has been sent/i);
    await shot(page, "staff-access-requested");
    expect((await page.context().cookies()).some((c) => c.name === "unimail_session")).toBe(false);
  });

  await test.step("administrator approves with a centre and role in the admin screen", async () => {
    await page.goto("/staff/login");
    await page.getByLabel(/university email/i).fill("admin@staff.example.edu");
    await page.getByRole("textbox", { name: "Mail2Go password" }).fill("synthetic-pass");
    await page.getByRole("button", { name: "Sign in with password" }).click();
    await page.waitForURL(/\/staff$/);
    await page.goto("/staff/admin/access");
    await expect(page.getByText("officer@staff.example.edu")).toBeVisible();
    await shot(page, "staff-requests");
    await page.getByRole("button", { name: /^approve$/i }).click();
    await expect(page.getByRole("status").filter({ hasText: /approved/i })).toBeVisible();
    expect((await page.request.post("/api/auth/logout", { headers: await csrfHeaders(page) })).ok()).toBe(true);
    await page.context().clearCookies();
  });

  await test.step("approved staff signs in and lands on the staff dashboard", async () => {
    await signInAs(request, { sub: "entra-oid-officer", upn: "officer@staff.example.edu" });
    await page.goto("/staff/login");
    await page.getByRole("link", { name: /sign in with your university account/i }).click();
    await page.waitForURL(/\/staff$/);
    await shot(page, "staff-dashboard");
  });

  await test.step("a personal Microsoft account is refused with a clear message", async () => {
    await page.context().clearCookies();
    await signInAs(request, { sub: "msa-1", upn: "2024999999@members.example.edu", tid: "9188040d-6c67-4c5b-b112-36a304b66dad" });
    await page.goto("/student/login");
    await page.getByRole("link", { name: /sign in with your university account/i }).click();
    await expect(page.getByRole("main").getByRole("alert")).toContainText(/personal microsoft accounts/i);
    await shot(page, "personal-account-refused");
  });
});
