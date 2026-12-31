import { readFileSync } from "node:fs";
import { expect, test, type APIRequestContext, type Page } from "@playwright/test";

/**
 * Local Mail2Go account onboarding and parcel-ready mail in real Chromium:
 * Next.js → Nest (PostgreSQL) → independent outbox worker → local capture relay.
 * Run via scripts/postgres-account-browser-test.sh (disposable database, synthetic identities).
 */

const API = `http://127.0.0.1:${process.env.STAGING_PORT}/api`;
const CAPTURE = process.env.MAIL_CAPTURE_FILE!;
const STUDENT = "onboard.student@synthetic.invalid";
const SHOTS = "review-artifacts";

type Mail = { to: string; subject: string; text: string };
const mailbox = (): Mail[] => { try { return readFileSync(CAPTURE, "utf8").trim().split("\n").filter(Boolean).map((line) => JSON.parse(line)); } catch { return []; } };
async function nextMail(to: string, subject: RegExp, after: number): Promise<Mail> {
  await expect.poll(() => mailbox().slice(after).some((m) => m.to === to && subject.test(m.subject)), { timeout: 20_000 }).toBe(true);
  return mailbox().slice(after).find((m) => m.to === to && subject.test(m.subject))!;
}
const linkPath = (mail: Mail) => new URL(/https?:\/\/\S+token=\S+/.exec(mail.text)![0]).pathname + new URL(/https?:\/\/\S+token=\S+/.exec(mail.text)![0]).search;

async function apiLogin(request: APIRequestContext, email: string) {
  const res = await request.post(`${API}/auth/login`, { data: { email, password: "synthetic-pass" } });
  expect(res.status()).toBe(200);
  return { authorization: `Bearer ${(await res.json()).token}` };
}

async function noSideScroll(page: Page) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
}

test.beforeAll(async ({ request }) => {
  for (const path of ["/activate", "/reset-password", "/student/forgot-password", "/student/login", "/student", "/login"]) await request.get(path, { timeout: 180_000 });
});

test("provisioned student activates, signs in, recovers the password and receives the Ready email", async ({ page, request }) => {
  let activation!: Mail;
  await test.step("administrator issues an activation link (real API, worker delivers to capture)", async () => {
    const before = mailbox().length;
    const admin = await apiLogin(request, "admin@synthetic.invalid");
    expect((await request.post(`${API}/admin/accounts/a-onboard/activation`, { headers: admin })).status()).toBe(202);
    activation = await nextMail(STUDENT, /activate your account/i, before);
    expect(activation.text).toMatch(/separate from your university or Outlook password/);
  });

  await test.step("student opens the link and creates a Mail2Go password", async () => {
    await page.goto(linkPath(activation));
    await expect(page.getByRole("heading", { name: /activate your mail2go account/i })).toBeVisible();
    await expect(page.getByText(/do not enter your university password here/i)).toBeVisible();
    for (const width of [320, 430, 390]) { await page.setViewportSize({ width, height: 844 }); await noSideScroll(page); }
    await page.screenshot({ path: `${SHOTS}/account-activate-390.png`, fullPage: true, animations: "disabled" });
    await page.getByLabel(/create a mail2go password/i).fill("Onboard-Mail2Go-1");
    await page.getByRole("button", { name: /activate account/i }).click();
    await expect(page.getByRole("main").getByRole("status")).toContainText(/account is activated/i);
    await page.screenshot({ path: `${SHOTS}/account-activated-390.png`, fullPage: true, animations: "disabled" });
  });

  await test.step("the same link cannot be used twice", async () => {
    await page.goto(linkPath(activation));
    await page.getByLabel(/create a mail2go password/i).fill("Second-Attempt-2");
    await page.getByRole("button", { name: /activate account/i }).click();
    await expect(page.getByRole("main").getByRole("alert")).toContainText(/invalid or has expired/i);
  });

  await test.step("first sign-in opens the student's own dashboard", async () => {
    await page.goto("/student/login");
    await page.getByLabel(/university email/i).fill(STUDENT);
    await page.getByRole("textbox", { name: "Mail2Go password" }).fill("Onboard-Mail2Go-1");
    await page.getByRole("button", { name: "Sign in with password" }).click();
    await expect(page).toHaveURL(/\/student$/);
    // Own (empty) list only: another student's ready parcel at the same centre is never shown.
    await expect(page.locator("body")).toContainText(/no parcels yet/i);
    await expect(page.locator("body")).not.toContainText(/OTHER-PARCEL-1/);
  });

  await test.step("staff Mark ready queues exactly one Ready email to the verified address", async () => {
    const before = mailbox().length;
    const staff = await apiLogin(request, "staff@synthetic.invalid");
    const reg = await request.post(`${API}/staff/parcels`, { headers: staff, data: { trackingNumber: "ONBOARD-READY-1", courier: "Synthetic", sizeClass: "M", labelName: "Onboard Student" } });
    const id = (await reg.json()).value.parcel.id;
    for (const [path, data] of [["recipient", { studentId: "onboard", recipientEvidence: { method: "student_id_on_label", labelIdentifier: "SYN-2001" } }], ["storage", { locationId: "loc-1" }], ["processing", undefined]] as const) expect((await request.post(`${API}/staff/parcels/${id}/${path}`, { headers: staff, data })).ok()).toBe(true);
    // Registration and processing: only the "received — not ready yet" email, never a Ready one.
    await expect.poll(() => mailbox().slice(before).filter((m) => m.to === STUDENT).map((m) => m.subject), { timeout: 20_000 }).toEqual([expect.stringMatching(/parcel received/i)]);
    const ready = await request.post(`${API}/staff/parcels/${id}/ready`, { headers: staff, data: { studentConfirmed: true, locationConfirmed: true, physicallyPresent: true } });
    expect(ready.ok()).toBe(true);
    const code = (await ready.json()).value.credential?.code as string | undefined;
    const mail = await nextMail(STUDENT, /ready for collection/i, before);
    // Real tracking number, never the internal parcel id.
    expect(mail.text).toContain("Tracking number: ONBOARD-READY-1");
    expect(mail.text + mail.subject).not.toMatch(/parcel_[0-9a-f]{8}/);
    expect(mail.text).not.toMatch(/token=|password/i);
    if (code) expect(mail.text).not.toContain(code);
    expect(mailbox().slice(before).filter((m) => m.to === STUDENT && /ready for collection/i.test(m.subject))).toHaveLength(1);
    await page.reload();
    await expect(page.locator("body")).toContainText("ONBOARD-READY-1");
    await page.screenshot({ path: `${SHOTS}/account-student-ready-390.png`, fullPage: true, animations: "disabled" });
  });

  await test.step("forgot password: generic reply, reset link, old password stops working", async () => {
    await page.context().clearCookies();
    const before = mailbox().length;
    await page.goto("/student/forgot-password");
    await page.getByLabel(/university email/i).fill(STUDENT);
    await page.getByRole("button", { name: /send reset link/i }).click();
    await expect(page.getByRole("main").getByRole("status")).toContainText(/if an account exists/i);
    await page.screenshot({ path: `${SHOTS}/account-forgot-390.png`, fullPage: true, animations: "disabled" });
    // The API answers the same for an address nobody has.
    const ask = async (email: string) => (await request.post(`${API}/auth/password-reset/request`, { data: { email } })).json();
    expect(await ask("nobody@synthetic.invalid")).toEqual({ ok: true, message: await page.getByRole("main").getByRole("status").innerText() });
    const reset = await nextMail(STUDENT, /reset your password/i, before);
    await page.goto(linkPath(reset));
    await expect(page.getByRole("heading", { name: /set a new password/i })).toBeVisible();
    await page.getByLabel(/new password/i).fill("Recovered-Mail2Go-3");
    await page.getByRole("button", { name: /update password/i }).click();
    await expect(page.getByRole("main").getByRole("status")).toContainText(/password has been updated/i);
    expect((await request.post(`${API}/auth/login`, { data: { email: STUDENT, password: "Onboard-Mail2Go-1" } })).status()).toBe(401);
    expect((await request.post(`${API}/auth/login`, { data: { email: STUDENT, password: "Recovered-Mail2Go-3" } })).status()).toBe(200);
  });
});
