import { createHash, randomBytes, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { expect, test, type Browser, type BrowserContext, type Page } from "@playwright/test";

/**
 * Mail2Go ID in real Chromium with the DevTools virtual authenticator (platform passkey with user
 * verification). Next.js → Nest (PostgreSQL) → worker → capture relay. Run via
 * scripts/postgres-mail2go-id-browser-test.sh. Synthetic identities only. Tests share one
 * administrator "device", so they run in order.
 */

test.describe.configure({ mode: "serial" });

const STUDENT = "2024777001@student.example.edu";
const OFFICER = "officer@example.edu";
const SHOTS = "review-artifacts";
const shot = (page: Page, name: string) => page.screenshot({ path: `${SHOTS}/mail2go-id-${name}-390.png`, fullPage: true, animations: "disabled" });
const mailbox = (): { to: string; subject: string; text: string }[] => { try { return readFileSync(process.env.MAIL_CAPTURE_FILE!, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l)); } catch { return []; } };
async function link(to: string, subject: RegExp) {
  await expect.poll(() => mailbox().some((m) => m.to === to && subject.test(m.subject)), { timeout: 20_000 }).toBe(true);
  const m = [...mailbox()].reverse().find((x) => x.to === to && subject.test(x.subject))!;
  const u = new URL(/https?:\/\/\S+token=\S+/.exec(m.text)![0]);
  return u.pathname + u.search;
}
type Device = { context: BrowserContext; page: Page };
/** A browser profile with its own platform authenticator — one "device". */
async function device(browser: Browser): Promise<Device> {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const page = await context.newPage();
  const cdp = await context.newCDPSession(page);
  await cdp.send("WebAuthn.enable");
  await cdp.send("WebAuthn.addVirtualAuthenticator", { options: { protocol: "ctap2", transport: "internal", hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true } });
  return { context, page };
}
const noOverflow = async (page: Page) => {
  for (const width of [320, 390]) { await page.setViewportSize({ width, height: 844 }); expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true); }
};
const csrf = async (d: Device) => ({ "x-csrf-token": decodeURIComponent((await d.context.cookies()).find((c) => c.name === "unimail_csrf")?.value ?? "") });

let admin: Device;

test.beforeAll(async ({ request }) => {
  for (const p of ["/id", "/id/student", "/id/staff", "/id/verify", "/id/passkey", "/id/recover", "/id/security", "/student", "/staff", "/staff/admin/access", "/staff/admin/recovery", "/login"]) await request.get(p, { timeout: 180_000 });
});
test.afterAll(async () => { await admin?.context.close(); });

test("administrator: provisioned account enrols a passkey from the setup link (no public admin sign-up)", async ({ browser }) => {
  admin = await device(browser);
  await admin.page.goto(`/id/verify?token=${encodeURIComponent(process.env.ADMIN_SETUP_TOKEN!)}`);
  await expect(admin.page.getByRole("heading", { name: /set up your passkey/i })).toBeVisible();
  await admin.page.getByRole("button", { name: /^continue$/i }).click();
  await admin.page.waitForURL(/\/id\/passkey/);
  await admin.page.getByRole("button", { name: /create passkey/i }).click();
  await admin.page.waitForURL(/\/staff$/);
  // The setup link is single-use.
  const again = await admin.page.request.post("/api/id/verify/link", { headers: await csrf(admin), data: { token: process.env.ADMIN_SETUP_TOKEN } });
  expect(again.status()).toBe(401);
});

test("student: create Mail2Go ID → passkey → sign in with the passkey alone → parcel appears; security page", async ({ browser }) => {
  const phone = await device(browser);
  const { page } = phone;
  await test.step("the sign-in page offers passkeys; Google is hidden because it isn't configured", async () => {
    await page.goto("/login");
    await expect(page.getByRole("button", { name: "Sign in with Passkey" })).toBeVisible();
    await expect(page.getByRole("link", { name: /continue with google/i })).toHaveCount(0);
    await noOverflow(page); await shot(page, "welcome");
  });
  await test.step("student email → confirmation link → details → create passkey", async () => {
    // The enrolment form is retired (accounts start at first sign-in); the server flow behind it remains.
    expect((await page.request.post("/api/id/enroll/student", { data: { email: STUDENT } })).status()).toBe(200);
    await page.goto(await link(STUDENT, /confirm your student email/i));
    await expect(page.getByLabel("Student ID")).toHaveValue("2024777001");
    await page.getByLabel("Your name").fill("Aina Passkey");
    await page.getByLabel("Campus").selectOption("c");
    await shot(page, "details");
    await page.getByRole("button", { name: /continue to passkey/i }).click();
    await page.waitForURL(/\/id\/passkey/);
    await noOverflow(page); await shot(page, "add-passkey");
    await page.getByRole("button", { name: /create passkey/i }).click();
    await page.waitForURL(/\/student$/);
  });
  await test.step("sign out, then sign back in with only the passkey", async () => {
    await phone.context.clearCookies();
    await page.goto("/login");
    await page.getByRole("button", { name: "Sign in with Passkey" }).click();
    await page.waitForURL(/\/student$/);
  });
  await test.step("a parcel registered by staff appears on the student's dashboard without a reload", async () => {
    const [student] = (await (await admin.page.request.get("/api/staff/students?q=2024777001")).json()) as { id: string }[];
    const reg = await admin.page.request.post("/api/staff/parcels", { headers: await csrf(admin), data: { trackingNumber: "ID-PARCEL-1", courier: "Synthetic", sizeClass: "M", labelName: "Aina", studentId: student.id, recipientEvidence: { method: "student_id_on_label", labelIdentifier: "2024777001" } } });
    expect(reg.ok(), await reg.text()).toBe(true);
    await expect(page.locator("body")).toContainText("ID-PARCEL-1", { timeout: 15_000 });
  });
  await test.step("security page lists the passkey and this device", async () => {
    await page.goto("/id/security");
    await expect(page.getByRole("heading", { name: "Passkeys" })).toBeVisible();
    await expect(page.getByText(/add a passkey on a second device/i)).toBeVisible();
    await expect(page.getByText(/^This device · /)).toBeVisible();
    await noOverflow(page); await shot(page, "security");
    expect(await (await page.request.get("/api/id/passkeys")).text()).not.toMatch(/public_?key|sign_?count/i);
  });
  await test.step("lost device: recovery from a new device signs out the old one", async () => {
    const replacement = await device(browser);
    expect((await replacement.page.request.post("/api/id/recover", { data: { email: STUDENT } })).status()).toBe(200);
    await replacement.page.goto(await link(STUDENT, /recover your account/i));
    await replacement.page.getByRole("button", { name: /^continue$/i }).click();
    await replacement.page.waitForURL(/\/id\/passkey/);
    await replacement.page.getByRole("button", { name: /create passkey/i }).click();
    await replacement.page.waitForURL(/\/student$/);
    expect((await page.request.get("/api/auth/me")).status()).toBe(401);   // old device signed out
    await replacement.context.close();
  });
  expect(mailbox().some((m) => m.to === STUDENT && /new passkey added/i.test(m.subject))).toBe(true);
  expect(mailbox().some((m) => m.to === STUDENT && /was recovered/i.test(m.subject))).toBe(true);
  await phone.context.close();
});

test("staff: apply → pending → administrator approves (fresh passkey check) → passkey setup → staff dashboard", async ({ browser }) => {
  const officer = await device(browser);
  await test.step("work email + staff ID → confirmation → pending approval (no access yet)", async () => {
    // Staff can't apply by themselves during the pilot...
    expect((await officer.page.request.post("/api/id/enroll/staff", { data: { email: OFFICER, staffNumber: "S12345" } })).status()).toBe(400);
    // ...so the later steps (mailbox proof, approval, setup) start from a link issued directly in the database.
    const token = randomBytes(32).toString("base64url");
    const db = new (await import("pg")).Pool({ connectionString: process.env.POSTGRES_RUNTIME_URL });
    await db.query("INSERT INTO email_verifications (id,email,purpose,token_hash,expires_at,staff_number) VALUES ($1,$2,'id_staff_application',$3,now()+interval '30 minutes','S12345')", [randomUUID(), OFFICER, createHash("sha256").update(token).digest("hex")]);
    await db.end();
    await officer.page.goto(`/id/verify?token=${token}`);
    await officer.page.getByLabel(/your full name/i).fill("Officer Om");
    await officer.page.getByRole("button", { name: /send request for approval/i }).click();
    await expect(officer.page.getByRole("heading", { name: /waiting for approval/i })).toBeVisible();
    await noOverflow(officer.page); await shot(officer.page, "staff-pending");
    expect((await officer.context.cookies()).some((c) => c.name === "unimail_session")).toBe(false);
  });
  await test.step("approval asks the administrator for the passkey again when the last check is old, then succeeds", async () => {
    // Make the administrator's last passkey check stale, as after a long session.
    const { Pool } = await import("pg");
    const pool = new Pool({ connectionString: process.env.POSTGRES_RUNTIME_URL });
    await pool.query("UPDATE legacy_auth_sessions s SET reauth_at=now()-interval '1 hour' FROM legacy_auth_accounts a WHERE a.id=s.account_id AND a.subject_id='adm'");
    await pool.end();
    await admin.page.goto("/staff/admin/access");
    await expect(admin.page.getByText(OFFICER)).toBeVisible();
    await shot(admin.page, "admin-approve");
    await admin.page.getByRole("button", { name: /^approve$/i }).click();   // → REAUTH_REQUIRED → passkey prompt (virtual authenticator) → retry
    await expect(admin.page.getByRole("status").filter({ hasText: /approved/i })).toBeVisible();
  });
  await test.step("staff sets up a passkey from the emailed link and reaches the staff dashboard", async () => {
    await officer.page.goto(await link(OFFICER, /set up your passkey/i));
    await officer.page.getByRole("button", { name: /^continue$/i }).click();
    await officer.page.waitForURL(/\/id\/passkey/);
    await officer.page.getByRole("button", { name: /create passkey/i }).click();
    await officer.page.waitForURL(/\/staff$/);
    await officer.context.clearCookies();
    await officer.page.goto("/login");
    await officer.page.getByRole("button", { name: "Sign in with Passkey" }).click();
    await officer.page.waitForURL(/\/staff$/);
    expect((await officer.page.request.get("/api/admin/staff-requests")).status()).toBe(200);
    expect((await (await officer.page.request.get("/api/admin/staff-requests")).json()).value).toEqual([]);
  });
  await officer.context.close();
});

test("staff recovery: lost device → request → administrator confirms identity and approves → new passkey", async ({ browser }) => {
  const replacement = await device(browser);
  await test.step("the staff member asks to recover; email alone gives no access", async () => {
    const asked = await replacement.page.request.post("/api/id/recover", { data: { email: OFFICER } });
    expect((await asked.json()).message).toMatch(/if an account exists/i);
    await expect.poll(() => mailbox().some((m) => m.to === OFFICER && /recovery requested/i.test(m.subject)), { timeout: 20_000 }).toBe(true);
    expect(mailbox().some((m) => m.to === OFFICER && /recover your account/i.test(m.subject))).toBe(false);
  });
  await test.step("administrator approves in the Account recovery screen", async () => {
    await admin.page.goto("/staff/admin/recovery");
    await expect(admin.page.getByText(OFFICER)).toBeVisible();
    await noOverflow(admin.page); await shot(admin.page, "admin-recovery");
    admin.page.once("dialog", (d) => void d.accept());
    await admin.page.getByRole("button", { name: /^approve$/i }).click();
    await expect(admin.page.getByRole("status").filter({ hasText: /recovery approved/i })).toBeVisible();
  });
  await test.step("the emailed link signs in on the new device; a new passkey is required and works", async () => {
    await replacement.page.goto(await link(OFFICER, /recover your account/i));
    await replacement.page.getByRole("button", { name: /^continue$/i }).click();
    await replacement.page.waitForURL(/\/id\/passkey/);
    await replacement.page.getByRole("button", { name: /create passkey/i }).click();
    await replacement.page.waitForURL(/\/staff$/);
    await replacement.context.clearCookies();
    await replacement.page.goto("/login");
    await replacement.page.getByRole("button", { name: "Sign in with Passkey" }).click();
    await replacement.page.waitForURL(/\/staff$/);
  });
  await replacement.context.close();
});
