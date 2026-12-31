import { expect, test, type Browser, type BrowserContext, type Page } from "@playwright/test";
import { Pool } from "pg";
import { signIn } from "./support/passwordless";

/**
 * Delivery references, fast intake and ownership claims in real browsers (phone, iPhone-size, desktop):
 * the student's own reference and address with working copy buttons; staff intake with a keyboard-wedge
 * scanner, exact-name hints, reference verification, identity conflict and "Save unmatched & scan next";
 * then a student claim approved by staff. Run via scripts/postgres-staging-browser-test.sh.
 */

test.describe.configure({ mode: "serial" });
const pg = new Pool({ connectionString: process.env.POSTGRES_STAGING_URL });
const one = async <T,>(sql: string, args: unknown[] = []) => (await pg.query(sql, args)).rows[0] as T;
let sfx = "", name = "", staff: { context: BrowserContext; page: Page };
const people: Record<"a" | "b" | "d", { id: string; email: string; number: string }> = {} as never;
let trackingRef = "", trackingUnmatched = "", refD = "";
const ALPHABET = "23456789ABCDEFGHJKMNPQRSTUVWXYZ";

async function signedIn(browser: Browser, path: string, email: string) {
  const context = await browser.newContext({ ...test.info().project.use });
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  const page = await context.newPage();
  await page.addInitScript(() => { try { localStorage.setItem("mail2go-tour-staff", "seen"); localStorage.setItem("mail2go-tour-student", "seen"); } catch { /* ignore */ } });
  await signIn(page, path, email);
  return { context, page };
}
const noOverflow = async (page: Page) => expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(1);
const refOf = async (userId: string) => (await one<{ reference: string } | undefined>(`SELECT reference FROM delivery_references WHERE user_id=$1 AND status='active'`, [userId]))?.reference;

test.beforeAll(async ({ request }) => {
  sfx = test.info().project.name.replace(/[^a-z0-9]/gi, "").toUpperCase().slice(0, 6);
  name = `Jason Hope ${sfx}`;
  // Two students with exactly the same name, and one Daniel — synthetic, this project only.
  for (const [k, label, display] of [["a", "JASON-A", name], ["b", "JASON-B", name], ["d", "DANIEL", `Daniel Tan ${sfx}`]] as const) {
    const number = `${label}-${sfx}`, email = `${number.toLowerCase()}@student.synthetic.invalid`, id = `${k}-${sfx.toLowerCase()}`;
    people[k] = { id, email, number };
    await pg.query(`INSERT INTO users (id,email,display_name,status) VALUES ($1,$2,$3,'active') ON CONFLICT DO NOTHING`, [id, email, display]);
    await pg.query(`INSERT INTO student_profiles (user_id,student_number,current_status,campus_id) VALUES ($1,$2,'active','c') ON CONFLICT DO NOTHING`, [id, number]);
    await pg.query(`INSERT INTO campus_memberships (user_id,campus_id,valid_from) VALUES ($1,'c',now()) ON CONFLICT DO NOTHING`, [id]);
    await pg.query(`INSERT INTO legacy_auth_accounts VALUES ($1,$2,'!passwordless','student',$3,false) ON CONFLICT DO NOTHING`, [`acct-${id}`, email, id]);
    await pg.query(`INSERT INTO eligible_identities (id,university_id,identity_type,identity_number,email,status,campus_id,source,verified_at,user_id) VALUES ($1,'u','student',$2,$3,'active','c','synthetic browser roster',now(),$4) ON CONFLICT DO NOTHING`, [`e-${id}`, number, email, id]);
  }
  // Daniel hasn't opened his dashboard here, so give him a reference directly (same format as the server's).
  refD = `M2G-${Array.from({ length: 8 }, () => ALPHABET[Math.floor(Math.random() * ALPHABET.length)]).join("")}`;
  await pg.query(`INSERT INTO delivery_references (reference,user_id,status) VALUES ($1,$2,'active') ON CONFLICT DO NOTHING`, [refD, people.d.id]);
  refD = (await refOf(people.d.id))!;
  trackingRef = `DLV${sfx}001`; trackingUnmatched = `DLV${sfx}002`;
  for (const path of ["/staff/login", "/staff", "/staff/register", "/staff/claims", "/student/login", "/student"]) await request.get(path, { timeout: 180_000 });
});
test.afterAll(async () => { await staff?.context.close(); await pg.end(); });

test("student: own delivery reference and real address, with working copy buttons", async ({ browser }) => {
  const s = await signedIn(browser, "/student/login", people.b.email);
  await expect(s.page.getByRole("heading", { name: /my delivery details/i })).toBeVisible();
  const ref = (await s.page.getByTestId("delivery-reference").textContent())!.trim();
  expect(ref).toMatch(/^M2G-[23456789ABCDEFGHJKMNPQRSTUVWXYZ]{8}$/);
  expect(ref).toBe(await refOf(people.b.id));
  await s.page.getByRole("button", { name: /copy reference/i }).click();
  await expect(s.page.getByRole("button", { name: /copied/i })).toBeVisible();
  expect(await s.page.evaluate(() => navigator.clipboard.readText())).toBe(ref);
  await s.page.getByRole("button", { name: /copy full address/i }).first().click();
  const centre = await one<{ name: string; address: string }>(`SELECT name,address FROM collection_centres WHERE id='cc'`);
  expect(await s.page.evaluate(() => navigator.clipboard.readText())).toBe(`${name} (${ref})\n${centre.name}\n${centre.address}`);
  // Only their own reference is ever shown.
  const other = await refOf(people.a.id);
  if (other) await expect(s.page.getByText(other)).toHaveCount(0);
  await noOverflow(s.page);
  await s.page.getByRole("heading", { name: /my delivery details/i }).scrollIntoViewIfNeeded();
  await s.page.screenshot({ path: `review-artifacts/delivery-details-${sfx.toLowerCase()}.png`, animations: "disabled" });
  await s.context.close();
});

test("staff: keyboard scanner, same-name hint, reference verified, identity conflict, Save unmatched & scan next", async ({ browser }) => {
  staff = await signedIn(browser, "/staff/login", "staff@synthetic.invalid");
  const page = staff.page;
  await page.goto("/staff/register");
  // Keyboard-wedge scanner: "/" focuses the tracking field, the scanner types the code and presses Enter.
  await page.locator("body").press("/");
  await expect(page.getByRole("textbox", { name: "Tracking number" })).toBeFocused();
  await page.keyboard.type(trackingRef, { delay: 5 });
  await page.keyboard.press("Enter");
  await expect(page.getByLabel(/name on label/i)).toBeFocused();   // Enter moved on, it didn't submit
  await expect(page.getByText(/there is a problem/i)).toHaveCount(0);
  await page.getByLabel("Courier").selectOption("Other");
  await page.getByLabel(/name on label/i).fill(name);
  await expect(page.locator('[data-match="ambiguous"]')).toContainText(/several students have this name/i);
  // The printed reference of the second Jason identifies exactly that account.
  const refB = (await refOf(people.b.id))!;
  await page.getByRole("textbox", { name: "ID on label (optional)" }).fill(refB.toLowerCase());
  await expect(page.locator('[data-match="verified"]').getByText(/reference matches this student/i)).toBeVisible();
  await expect(page.getByText(people.b.number).first()).toBeVisible();
  await noOverflow(page);
  await page.screenshot({ path: `review-artifacts/intake-reference-${sfx.toLowerCase()}.png`, fullPage: true, animations: "disabled" });
  await page.getByRole("button", { name: "Register & Notify" }).click();
  await expect(page.getByText(`Saved · ${name}`)).toBeVisible();
  const p = await one<{ id: string; student_user_id: string }>(`SELECT id,student_user_id FROM parcels WHERE tracking_number=$1`, [trackingRef]);
  expect(p.student_user_id).toBe(people.b.id);
  expect((await one<{ metadata: { recipientEvidence: string } }>(`SELECT metadata FROM audit_events WHERE entity_id=$1 AND action='parcel.registered'`, [p.id])).metadata.recipientEvidence).toBe("delivery_reference_on_label");
  expect((await pg.query(`SELECT DISTINCT student_user_id FROM notifications WHERE parcel_id=$1`, [p.id])).rows.map((r) => r.student_user_id)).toEqual([people.b.id]);

  // Scenario D: Daniel's reference next to Jason's name.
  await expect(page.getByRole("textbox", { name: "Tracking number" })).toHaveValue(""); // ready for the next parcel
  await page.getByRole("textbox", { name: "Tracking number" }).fill(`DLV${sfx}009`);
  await page.getByLabel(/name on label/i).fill(name);
  await page.getByRole("textbox", { name: "ID on label (optional)" }).fill(refD);
  await expect(page.locator('[data-match="conflict"]')).toBeVisible();
  await expect(page.getByText(people.d.number).first()).toBeVisible();

  // Path B: a name only — save unmatched and go straight to the next scan.
  await page.getByRole("textbox", { name: "ID on label (optional)" }).fill("");
  await page.getByRole("textbox", { name: "Tracking number" }).fill(trackingUnmatched);
  await page.getByLabel("Courier").selectOption("Other");
  await page.getByLabel(/name on label/i).fill(name);
  const t0 = Date.now();
  await page.getByRole("button", { name: "Save & scan next" }).click();
  await expect(page.getByRole("textbox", { name: "Tracking number" })).toHaveValue("");
  console.log(`    (${test.info().project.name}: save-unmatched round trip ${Date.now() - t0} ms)`);
  const u = await one<{ id: string; student_user_id: string | null; storage_location_id: string | null }>(`SELECT id,student_user_id,storage_location_id FROM parcels WHERE tracking_number=$1`, [trackingUnmatched]);
  expect(u.student_user_id).toBeNull();
  expect(u.storage_location_id).not.toBeNull();
  expect((await one<{ n: string }>(`SELECT count(*) n FROM notifications WHERE parcel_id=$1`, [u.id])).n).toBe("0");
});

test("student claims the unidentified parcel; staff verify and approve; it appears on their account", async ({ browser }) => {
  const a = await signedIn(browser, "/student/login", people.a.email);
  // Searching the tracking number says only that such a parcel is recorded, then offers both ways to prove ownership.
  await a.page.getByRole("textbox", { name: "Find a parcel" }).fill(trackingUnmatched.toLowerCase());
  await a.page.getByRole("button", { name: "Find", exact: true }).click();
  await expect(a.page.getByText(/recipient verification required/i)).toBeVisible();
  await a.page.getByRole("button", { name: /verify at parcel centre/i }).click();
  await expect(a.page.getByRole("heading", { name: /my delivery details/i })).toBeInViewport();
  await a.page.getByRole("button", { name: /verify parcel online/i }).click();
  await expect(a.page.getByRole("heading", { name: /claim my parcel/i })).toBeInViewport();
  await a.page.getByLabel(/courier tracking number/i).fill(trackingUnmatched.toLowerCase());
  await a.page.getByLabel(/your shipment record/i).selectOption("online_store_order");
  await a.page.getByLabel(/order or shipment reference/i).fill(`ORDER-${sfx}-778899`);
  await a.page.getByLabel(/what the record shows/i).fill("Order page shows this tracking number, my name and the campus address.");
  await noOverflow(a.page);
  await a.page.getByRole("button", { name: /submit claim/i }).click();
  await expect(a.page.getByText(/claim has been received/i)).toBeVisible();
  await expect(a.page.getByTestId("my-claim").filter({ hasText: trackingUnmatched.slice(-4) })).toContainText(/being checked/i);

  await staff.page.goto("/staff/claims");
  const card = staff.page.getByTestId("claim-card").filter({ hasText: trackingUnmatched });
  await expect(card).toBeVisible();
  await expect(card).toContainText(people.a.number);
  await card.getByRole("checkbox").check();
  await card.getByRole("button", { name: /approve and assign/i }).click();
  await expect(card).toHaveCount(0);
  expect((await one<{ student_user_id: string }>(`SELECT student_user_id FROM parcels WHERE tracking_number=$1`, [trackingUnmatched])).student_user_id).toBe(people.a.id);

  await a.page.reload();
  await expect(a.page.getByTestId("my-claim").filter({ hasText: trackingUnmatched.slice(-4) })).toContainText(/approved/i);
  await expect(a.page.getByRole("button", { name: new RegExp(trackingUnmatched) })).toBeVisible();
  await a.page.screenshot({ path: `review-artifacts/claim-approved-${sfx.toLowerCase()}.png`, fullPage: true, animations: "disabled" });
  await a.context.close();
});
