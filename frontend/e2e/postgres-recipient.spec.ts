import { expect, test, type BrowserContext, type Page } from "@playwright/test";
import { Pool } from "pg";
import { sentTo, signIn } from "./support/passwordless";

/**
 * Recipient safety in real browsers (phone, iPhone-size and desktop projects): passwordless staff
 * sign-in, three students with the same name, label-identifier evidence checked by the server,
 * unmatched intake, shelf assignment, notifications to the right student only, supervisor-only
 * correction, QR revocation and reissue, and handover. Run via scripts/postgres-staging-browser-test.sh
 * (disposable database, synthetic records, local email stub).
 */

test.describe.configure({ mode: "serial" });
const pg = new Pool({ connectionString: process.env.POSTGRES_STAGING_URL });
const one = async <T,>(sql: string, args: unknown[] = []) => (await pg.query(sql, args)).rows[0] as T;
const AMIR = (n: number) => `amir-00${n}@student.synthetic.invalid`;
let sfx = "", staff: { context: BrowserContext; page: Page }, parcelId = "", firstCode = "";

const csrf = async (c: BrowserContext) => ({ "x-csrf-token": decodeURIComponent((await c.cookies()).find((k) => k.name === "unimail_csrf")?.value ?? ""), "content-type": "application/json" });
const api = async (d: { context: BrowserContext; page: Page }, path: string, data: unknown = {}) => d.page.request.post(`/api${path}`, { headers: await csrf(d.context), data });
async function signedIn(browser: import("@playwright/test").Browser, path: string, email: string) {
  const context = await browser.newContext({ ...test.info().project.use });
  const page = await context.newPage();
  await page.addInitScript(() => { try { localStorage.setItem("mail2go-tour-staff", "seen"); localStorage.setItem("mail2go-tour-student", "seen"); } catch { /* ignore */ } });
  await signIn(page, path, email);
  return { context, page };
}
const noOverflow = async (page: Page) => expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(1);

test.beforeAll(async ({ request }) => {
  sfx = test.info().project.name.replace(/[^a-z0-9]/gi, "").toUpperCase().slice(0, 6);
  for (const path of ["/staff/login", "/staff", "/staff/register", "/staff/scan", "/staff/parcels", "/student/login", "/student"]) await request.get(path, { timeout: 180_000 });
});
test.afterAll(async () => { await staff?.context.close(); await pg.end(); });

test("counter staff: passwordless sign-in, identical names told apart, label ID checked by the server", async ({ browser }) => {
  staff = await signedIn(browser, "/staff/login", "staff@synthetic.invalid");
  await expect(staff.page).toHaveURL(/\/staff$/);
  const page = staff.page;
  await page.goto("/staff/register");
  const tracking = `RCP${sfx}001`;
  await page.getByRole("textbox", { name: "Tracking number" }).fill(tracking);
  await page.getByLabel("Courier").selectOption("Other");
  await page.getByRole("button", { name: /search manually/i }).click();
  await page.getByRole("combobox", { name: "Student" }).fill("Muhammad Amir");
  const options = page.getByRole("listbox").getByRole("option");
  await expect(options).toHaveCount(3);
  for (const n of [1, 2, 3]) await expect(options.filter({ hasText: `AMIR-00${n}` })).toHaveCount(1);
  await noOverflow(page);
  await page.screenshot({ path: `review-artifacts/recipient-same-name-${sfx.toLowerCase()}.png`, fullPage: true, animations: "disabled" });
  await options.filter({ hasText: "AMIR-002" }).click();
  // Evidence: the dropdown alone is not enough — the server checks the identifier printed on the label.
  await page.getByLabel(/how was the recipient verified/i).selectOption("student_id_on_label");
  await page.getByLabel(/student id as printed on the label/i).fill("AMIR-001");   // label belongs to another Amir
  await page.getByRole("button", { name: "Register & Notify" }).click();
  await expect(page.getByText(/doesn't match the selected student/i)).toBeVisible();
  expect(await one(`SELECT 1 FROM parcels WHERE tracking_number=$1`, [tracking])).toBeUndefined();
  await page.getByLabel(/student id as printed on the label/i).fill("AMIR-002");
  await page.screenshot({ path: `review-artifacts/recipient-evidence-${sfx.toLowerCase()}.png`, fullPage: true, animations: "disabled" });
  await page.getByRole("button", { name: "Register & Notify" }).click();
  await expect(page.getByText("Saved · Muhammad Amir")).toBeVisible();
  const p = await one<{ id: string; student_user_id: string; storage_location_id: string | null }>(`SELECT id,student_user_id,storage_location_id FROM parcels WHERE tracking_number=$1`, [tracking]);
  parcelId = p.id;
  expect(p.student_user_id).toBe("amir2");
  expect(p.storage_location_id).not.toBeNull();   // shelf assigned at intake
  const ev = await one<{ metadata: Record<string, unknown> }>(`SELECT metadata FROM audit_events WHERE entity_id=$1 AND action='parcel.registered'`, [parcelId]);
  expect(ev.metadata).toMatchObject({ recipientEvidence: "student_id_on_label", labelIdentifierMatched: true });
  // Only the verified student is notified.
  expect((await pg.query(`SELECT student_user_id FROM notifications WHERE parcel_id=$1`, [parcelId])).rows.map((r) => r.student_user_id)).toEqual(["amir2"]);
  await expect.poll(() => sentTo(AMIR(2)).some((m) => m.subject.includes(tracking))).toBe(true);
  expect(sentTo(AMIR(1)).some((m) => m.subject.includes(tracking)) || sentTo(AMIR(3)).some((m) => m.subject.includes(tracking))).toBe(false);
});

test("unmatched intake: a name alone is saved under Exceptions, with no email or QR", async () => {
  const page = staff.page;
  await page.goto("/staff/register");
  const tracking = `RCP${sfx}002`;
  await page.getByRole("textbox", { name: "Tracking number" }).fill(tracking);
  await page.getByLabel("Courier").selectOption("Other");
  await page.getByLabel(/name on label/i).fill("Muhammad Amir");
  await expect(page.locator('[data-match="ambiguous"]')).toBeVisible();
  await page.getByRole("button", { name: "Save & scan next" }).click();
  await expect(page.getByText("Saved to Exceptions", { exact: true })).toBeVisible();
  const p = await one<{ id: string; student_user_id: string | null }>(`SELECT id,student_user_id FROM parcels WHERE tracking_number=$1`, [tracking]);
  expect(p.student_user_id).toBeNull();
  expect((await one<{ n: string }>(`SELECT count(*) n FROM notifications WHERE parcel_id=$1`, [p.id])).n).toBe("0");
  expect((await one<{ n: string }>(`SELECT count(*) n FROM pickup_credentials WHERE parcel_id=$1`, [p.id])).n).toBe("0");
});

test("Ready → QR for the student; counter staff can't move it; a supervisor corrects it in the UI; old QR dies; new QR collects", async ({ browser }) => {
  expect((await api(staff, `/staff/parcels/${parcelId}/processing`)).ok()).toBe(true);
  expect((await api(staff, `/staff/parcels/${parcelId}/ready`, { studentConfirmed: true, locationConfirmed: true, physicallyPresent: true })).ok()).toBe(true);
  const amir2 = await signedIn(browser, "/student/login", AMIR(2));
  firstCode = (await (await api(amir2, `/student/parcels/${parcelId}/credential`)).json()).credential.code;
  expect(firstCode.length).toBeGreaterThan(8);

  // Counter staff: direct API call, with evidence and a reason — still refused (supervisor-only).
  const denied = await api(staff, `/staff/parcels/${parcelId}/recipient`, { studentId: "amir3", reason: "Label misread at intake by the counter", recipientEvidence: { method: "student_id_on_label", labelIdentifier: "AMIR-003" } });
  expect(denied.status()).toBe(403);
  expect((await one<{ student_user_id: string }>(`SELECT student_user_id FROM parcels WHERE id=$1`, [parcelId])).student_user_id).toBe("amir2");

  // Wrong recipient found: hold (revokes the QR), then a supervisor corrects it through the parcel screen.
  expect((await api(staff, `/staff/parcels/${parcelId}/hold`, { reason: "wrong_recipient" })).ok()).toBe(true);
  const sup = await signedIn(browser, "/staff/login", "supervisor@synthetic.invalid");
  await sup.page.goto(`/staff/parcels?id=${parcelId}`);
  await expect(sup.page.getByRole("heading", { name: /correct the recipient/i })).toBeVisible();
  await sup.page.getByRole("combobox", { name: "Student" }).last().fill("Muhammad Amir");
  await sup.page.getByRole("listbox").getByRole("option").filter({ hasText: "AMIR-003" }).click();
  await sup.page.getByLabel(/how was the recipient verified/i).selectOption("student_id_on_label");
  await sup.page.getByLabel(/student id as printed on the label/i).fill("AMIR-003");
  await sup.page.getByLabel(/reason for the correction/i).fill("Label shows AMIR-003; intake picked the wrong Amir");
  await noOverflow(sup.page);
  await sup.page.screenshot({ path: `review-artifacts/recipient-supervisor-correction-${sfx.toLowerCase()}.png`, fullPage: true, animations: "disabled" });
  await sup.page.getByRole("button", { name: /save recipient/i }).click();
  await expect.poll(async () => (await one<{ student_user_id: string }>(`SELECT student_user_id FROM parcels WHERE id=$1`, [parcelId])).student_user_id).toBe("amir3");
  const fix = await one<{ actor_id: string; metadata: Record<string, unknown> }>(`SELECT actor_id,metadata FROM audit_events WHERE entity_id=$1 AND action='parcel.recipient_corrected'`, [parcelId]);
  expect(fix.actor_id).toBe("sup");
  expect(fix.metadata).toMatchObject({ previousStudentId: "amir2", studentUserId: "amir3", recipientEvidence: "student_id_on_label" });

  // The former student no longer sees it; the old QR is dead.
  expect(((await (await amir2.page.request.get("/api/student/parcels")).json()) as { id: string }[]).some((x) => x.id === parcelId)).toBe(false);
  expect((await api(staff, "/staff/pickup/verify", { code: firstCode })).status()).toBe(401);

  // Fresh readiness for the new student, then a new QR — only theirs works at the counter.
  expect((await api(sup, `/staff/parcels/${parcelId}/release`)).ok()).toBe(true);
  expect((await api(sup, `/staff/parcels/${parcelId}/ready`, { studentConfirmed: true, locationConfirmed: true, physicallyPresent: true })).ok()).toBe(true);
  const amir3 = await signedIn(browser, "/student/login", AMIR(3));
  const newCode = (await (await api(amir3, `/student/parcels/${parcelId}/credential`)).json()).credential.code as string;
  expect(newCode).not.toBe(firstCode);
  await expect.poll(() => sentTo(AMIR(3)).some((m) => /ready/i.test(m.subject) && m.subject.includes(`RCP${sfx}001`))).toBe(true);

  const scan = staff.page;
  await scan.goto("/staff/scan");
  await scan.getByLabel(/enter the pickup code/i).fill(firstCode);
  await scan.getByRole("button", { name: /^verify$/i }).click();
  await expect(scan.getByText(/do not hand over any parcel/i)).toBeVisible();
  await scan.goto("/staff/scan");
  await scan.getByLabel(/enter the pickup code/i).fill(newCode);
  await scan.getByRole("button", { name: /^verify$/i }).click();
  await expect(scan.getByRole("button", { name: /confirm handover/i })).toBeDisabled();
  await scan.getByRole("checkbox", { name: /checked the student id card/i }).check();
  await scan.getByRole("button", { name: /confirm handover/i }).click();
  await expect(scan.getByRole("heading", { name: /handover complete/i })).toBeVisible();
  await noOverflow(scan);
  expect(await one(`SELECT status,student_user_id FROM parcels WHERE id=$1`, [parcelId])).toEqual({ status: "collected", student_user_id: "amir3" });
  expect((await one<{ student_user_id: string }>(`SELECT student_user_id FROM handover_records WHERE parcel_id=$1`, [parcelId])).student_user_id).toBe("amir3");
  for (const d of [amir2, amir3, sup]) await d.context.close();
});
