import { readFileSync } from "node:fs";
import { expect, test, type APIRequestContext, type Page } from "@playwright/test";

/**
 * Google Workspace sign-in in real Chromium (390 px): Next.js → Nest (PostgreSQL) → worker → capture relay,
 * with a synthetic Google-style provider. Run via scripts/postgres-google-browser-test.sh. Synthetic data only.
 */

const API = `http://127.0.0.1:${process.env.STAGING_PORT}/api`;
const IDP = `http://127.0.0.1:${process.env.IDP_PORT}`;
const STUDENT = { sub: "g-oid-aina", hd: "student.example.edu", email: "2024555001@student.example.edu", name: "Aina Google" };
const SHOTS = "review-artifacts";
const shot = (page: Page, name: string) => page.screenshot({ path: `${SHOTS}/google-${name}-390.png`, fullPage: true, animations: "disabled" });
const mailbox = (): { to: string; subject: string; text: string }[] => { try { return readFileSync(process.env.MAIL_CAPTURE_FILE!, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l)); } catch { return []; } };
const as = (request: APIRequestContext, who: Record<string, unknown>) => request.post(`${IDP}/__as`, { data: who });
async function continueWithGoogle(page: Page, path: string) {
  await page.goto(path);
  const google = page.getByRole("link", { name: /continue with google/i });
  await expect(google).toBeVisible();
  await expect(page.getByRole("link", { name: /sign in with your/i })).toHaveCount(0);   // Microsoft hidden
  await google.click();
}
async function admin(request: APIRequestContext) {
  const r = await request.post(`${API}/auth/login`, { data: { email: "admin@example.edu", password: "synthetic-pass" } });
  return { authorization: `Bearer ${(await r.json()).token}` };
}

test.beforeAll(async ({ request }) => {
  for (const path of ["/student/login", "/staff/login", "/login", "/login/sso", "/student/onboarding", "/student", "/staff", "/register", "/link-google"]) await request.get(path, { timeout: 180_000 });
});

test("student: Continue with Google → onboarding → parcel updates appear → QR handover → collected; replay refused", async ({ page, request }) => {
  await test.step("only Continue with Google is offered; a personal account is refused", async () => {
    await as(request, { sub: "personal-1", email: "someone@gmail.com" });
    await continueWithGoogle(page, "/student/login");
    await expect(page.getByRole("main").getByRole("alert")).toContainText(/personal google accounts/i);
    await expect(page.getByRole("link", { name: /continue with google/i })).toBeVisible();
    await shot(page, "personal-refused");
  });

  await test.step("university student account is registered; student number comes from the verified address", async () => {
    await as(request, STUDENT);
    await continueWithGoogle(page, "/student/login");
    await page.waitForURL(/\/student\/onboarding$/);
    await expect(page.getByLabel("Student ID")).toHaveValue("2024555001");
    await expect(page.getByLabel("Student ID")).toHaveAttribute("readonly", "");
    await shot(page, "onboarding");
    await page.getByLabel("Campus").selectOption("c");
    await page.getByRole("button", { name: /continue to my parcels/i }).click();
    await page.waitForURL(/\/student$/);
  });

  // Staff for the counter actions: approved through the real request flow in the next test's helper.
  const staffSession = await (async () => {
    const officer = { sub: "g-oid-counter", hd: "example.edu", email: "counter@example.edu", name: "Counter Staff" };
    const ctx = await page.context().browser()!.newContext();
    const p = await ctx.newPage();
    await as(request, officer);
    await continueWithGoogle(p, "/staff/login");
    await p.waitForURL(/notice=access_requested/);
    const adm = await admin(request);
    const reqs = (await (await request.get(`${API}/admin/staff-requests`, { headers: adm })).json()).value as { id: string; email: string }[];
    const r = reqs.find((x) => x.email === officer.email)!;
    expect((await request.post(`${API}/admin/staff-requests/${r.id}/decision`, { headers: adm, data: { approve: true, centreId: "cc", role: "counter_staff", permissions: [] } })).ok()).toBe(true);
    await as(request, officer);
    await continueWithGoogle(p, "/staff/login");
    await p.waitForURL(/\/staff$/);
    const csrf = decodeURIComponent((await ctx.cookies()).find((c) => c.name === "unimail_csrf")?.value ?? "");
    return { page: p, ctx, post: (path: string, data?: unknown) => p.request.post(`/api${path}`, { headers: { "x-csrf-token": csrf }, data }) };
  })();

  let parcelId = "";
  await test.step("staff registers a parcel for this student; it appears on the student's dashboard without a reload", async () => {
    const found = await staffSession.page.request.get("/api/staff/students?q=2024555001");
    const [match] = (await found.json()) as { id: string }[];
    const reg = await staffSession.post("/staff/parcels", { trackingNumber: "GOOGLE-JOURNEY-1", courier: "Synthetic", sizeClass: "M", labelName: "Aina", studentId: match.id, recipientEvidence: { method: "student_id_on_label", labelIdentifier: "2024555001" } });
    expect(reg.ok(), await reg.text()).toBe(true);
    parcelId = (await reg.json()).value.parcel.id;
    await expect(page.locator("body")).toContainText("GOOGLE-JOURNEY-1", { timeout: 15_000 });
    await expect.poll(() => mailbox().filter((m) => m.to === STUDENT.email && /parcel received/i.test(m.subject)).length, { timeout: 15_000 }).toBe(1);
  });

  await test.step("Mark ready reaches the student (dashboard + one Ready email)", async () => {
    for (const [path, data] of [["storage", { locationId: "loc-1" }], ["processing", undefined], ["ready", { studentConfirmed: true, locationConfirmed: true, physicallyPresent: true }]] as const) expect((await staffSession.post(`/staff/parcels/${parcelId}/${path}`, data)).ok()).toBe(true);
    await expect(page.getByRole("button", { name: /show pickup qr/i }).first()).toBeVisible({ timeout: 15_000 });
    await expect.poll(() => mailbox().filter((m) => m.to === STUDENT.email && /ready for collection/i.test(m.subject)).length, { timeout: 15_000 }).toBe(1);
    await shot(page, "ready");
  });

  await test.step("QR verified and handed over by staff; student sees it collected; the same QR is refused", async () => {
    await page.getByRole("button", { name: /show pickup qr/i }).first().click();
    await expect(page.locator("svg").first()).toBeVisible();
    const csrf = decodeURIComponent((await page.context().cookies()).find((c) => c.name === "unimail_csrf")?.value ?? "");
    const code = (await (await page.request.post(`/api/student/parcels/${parcelId}/credential`, { headers: { "x-csrf-token": csrf }, data: {} })).json()).credential.code as string;
    expect((await staffSession.post("/staff/pickup/verify", { code })).ok()).toBe(true);
    expect((await staffSession.post("/staff/pickup/confirm", { code, identityConfirmed: true, identityMethod: "student_id_card" })).ok()).toBe(true);
    await expect(page.locator("body")).toContainText(/collected/i, { timeout: 15_000 });
    await shot(page, "collected");
    expect((await staffSession.post("/staff/pickup/confirm", { code, identityConfirmed: true, identityMethod: "student_id_card" })).status()).toBe(409);
  });
  await staffSession.ctx.close();
});

test("existing account: Google sign-in emails a confirmation; linking happens only after the person confirms", async ({ page, request }) => {
  const before = mailbox().length;
  await as(request, { sub: "g-oid-admin", hd: "example.edu", email: "admin@example.edu", name: "Centre Admin" });
  await continueWithGoogle(page, "/staff/login");
  await page.waitForURL(/notice=google_link_sent/);
  await expect(page.getByRole("main").getByRole("status")).toContainText(/emailed a link/i);
  await expect.poll(() => mailbox().slice(before).filter((m) => m.to === "admin@example.edu").length, { timeout: 15_000 }).toBe(1);
  const mail = mailbox().slice(before).find((m) => m.to === "admin@example.edu")!;
  const link = new URL(/https?:\/\/\S+token=\S+/.exec(mail.text)![0]);
  await page.goto(link.pathname + link.search);
  await shot(page, "link-confirm");
  await page.getByRole("button", { name: /yes, connect google sign-in/i }).click();
  await page.waitForURL(/\/staff$/);
  // From now on Google signs this account in directly.
  await page.context().clearCookies();
  await as(request, { sub: "g-oid-admin", hd: "example.edu", email: "admin@example.edu" });
  await continueWithGoogle(page, "/staff/login");
  await page.waitForURL(/\/staff$/);
});
