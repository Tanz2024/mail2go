import { expect, test, type Page } from "@playwright/test";
import { signIn } from "./support/passwordless";

/**
 * PostgreSQL staging: full staff → student → staff collection in real
 * Chromium (Pixel 7 profile) through the web UI. Synthetic records only.
 * Run via scripts/postgres-staging-browser-test.sh (disposable database).
 *
 * Sessions are HttpOnly cookies (same contract as the SQLite API), so full
 * page loads keep the user signed in.
 */

const TRACKING = "SYNBROWSER001";
const HOLD_TRACKING = "SYNHOLD001";

/** Navigation through the app's own links (as staff use it on a phone). */
async function go(page: Page, name: RegExp) {
  const visibleLink = page.locator("a:visible").filter({ hasText: name }).first();
  if (await visibleLink.count()) return visibleLink.click();
  const link = page.getByRole("link", { name }).first();
  if (await link.isVisible()) return link.click();
  const dialog = page.getByRole("dialog");
  if (await dialog.isVisible()) {
    const nested = dialog.getByRole("link", { name }).first();
    if (await nested.isVisible()) return nested.click();
    await dialog.getByRole("button", { name: /close/i }).click();
  }
  const taskLink = page.getByRole("navigation", { name: "Staff tasks" }).getByRole("link", { name }).first();
  if (await taskLink.isVisible()) return taskLink.click();
  const routeLink = page.locator('a[href="/staff/parcels"], a[href="/demo/staff/parcels"]').first();
  if (await routeLink.count()) return page.goto("/staff/parcels");
  // Task screens (e.g. pickup after a handover) may show no nav link for this page: go by route.
  const route = [[/parcels/i, "/staff/parcels"], [/register|add/i, "/staff/register"], [/hand over|pickup/i, "/staff/scan"]].find(([re]) => (re as RegExp).test(name.source));
  if (route) return page.goto(route[1] as string);
  await page.getByRole("button", { name: /account and more/i }).click();
  await page.getByRole("dialog").getByRole("link", { name }).first().click();
}

// Next dev compiles routes on first visit and may force a full reload, which would drop the
// in-memory staging session mid-test. Compile every route the test visits first.
test.beforeAll(async ({ request }) => {
  for (const path of ["/staff/login", "/staff", "/staff/register", "/staff/scan", "/staff/parcels", "/student/login", "/student"]) await request.get(path, { timeout: 180_000 });
});

test("PostgreSQL staging staff-to-student collection workflow", async ({ browser, page }) => {
  await test.step("1. staff signs in", async () => {
    await signIn(page, "/staff/login", "staff@synthetic.invalid");
    await expect(page).toHaveURL(/\/staff$/);
    await expect(page.getByRole("main")).toBeVisible();
    await expect(page.locator("body")).not.toContainText(/password_hash|token_hash|synthetic-pass/i);
    await page.screenshot({ path: "review-artifacts/postgres-staff-queue-390.png", fullPage: true, animations: "disabled" });
  });

  await test.step("2–4. staff registers the parcel, assigns the student and a shelf", async () => {
    await go(page, /^(register parcel|add)$/i);
    await page.waitForURL(/\/staff\/register/);
    await page.screenshot({ path: "review-artifacts/postgres-register-390.png", fullPage: true, animations: "disabled" });
    await page.getByRole("textbox", { name: "Tracking number" }).fill(TRACKING);
    // No courier is detected from a synthetic tracking number, so the officer chooses it.
    await page.getByLabel("Courier").selectOption("Other");
    // The ID printed on the label identifies the student; the server checks it.
    await page.getByRole("textbox", { name: "ID on label (optional)" }).fill("SYN-1");
    await expect(page.locator('[data-match="verified"]')).toContainText("Synthetic Student");
    await page.getByRole("button", { name: "Register & Notify" }).click();
    await expect(page.getByText("Saved · Synthetic Student")).toBeVisible();
  });

  await test.step("5. staff starts processing", async () => {
    await page.getByRole("link", { name: "Open", exact: true }).click();
    await page.waitForURL(/\/staff\/parcels\?id=/);
    await page.screenshot({ path: "review-artifacts/postgres-parcel-details-430.png", fullPage: true, animations: "disabled" });
    await page.getByRole("button", { name: /start processing/i }).click();
    await expect(page.getByText(/processing started/i)).toBeVisible();
  });

  await test.step("6. staff marks it ready after the three checks", async () => {
    const markReady = page.getByRole("button", { name: /mark ready/i });
    for (const name of [/recipient matches/i, /shelf location is correct/i, /parcel is on the shelf/i]) {
      await expect(markReady).toBeDisabled();
      await page.getByRole("checkbox", { name }).check();
    }
    await markReady.click();
    await expect(page.getByText(/ready/i).first()).toBeVisible();
  });

  const studentContext = await browser.newContext({ ...test.info().project.use });
  const student = await studentContext.newPage();
  let code = "";

  await test.step("7–9. student signs in separately, sees the parcel and obtains the QR", async () => {
    await signIn(student, "/student/login", "syn-1@student.synthetic.invalid");
    await expect(student).toHaveURL(/\/student/);
    await expect(student.getByRole("button", { name: new RegExp(`^${TRACKING} `) })).toBeVisible();
    await student.getByRole("button", { name: /show pickup qr/i }).first().click();
    const dialog = student.getByRole("dialog");
    await expect(dialog.getByRole("heading", { name: /pickup qr/i })).toBeVisible();
    await expect(dialog.locator("svg title")).toHaveText(new RegExp(TRACKING));
    await expect(dialog.locator("svg").first()).toBeVisible();
    code = ((await dialog.locator("p.font-mono").last().textContent()) ?? "").trim();
    expect(code.length).toBeGreaterThan(8);
    await student.screenshot({ path: "test-results/postgres-staging-student-qr.png", animations: "disabled" });
  });

  await test.step("10–11. staff verifies the QR; verification alone does not collect", async () => {
    await go(page, /^(hand over parcel|pickup)$/i);
    await page.getByLabel(/enter the pickup code/i).fill(code);
    await page.getByRole("button", { name: /^verify$/i }).click();
    await expect(page.getByRole("button", { name: /confirm handover/i })).toBeVisible();
    // Still waiting: confirm is disabled until identity is checked, and the student still sees "ready".
    await expect(page.getByRole("button", { name: /confirm handover/i })).toBeDisabled();
    await student.reload();
    await expect(student.getByRole("button", { name: /show pickup qr/i }).first()).toBeVisible();
  });

  await test.step("12–14. staff checks identity, explicitly confirms handover, parcel collected", async () => {
    await page.getByRole("checkbox", { name: /checked the student id card/i }).check();
    await page.getByRole("button", { name: /confirm handover/i }).click();
    await expect(page.getByRole("heading", { name: /handover complete/i })).toBeVisible();
    await page.screenshot({ path: "review-artifacts/postgres-pickup-handover-320.png", fullPage: true, animations: "disabled" });
  });

  await test.step("15. the shelf is released", async () => {
    await expect(page.getByRole("status").filter({ hasText: /is now free/i })).toBeVisible();
    await page.screenshot({ path: "test-results/postgres-staging-handover-complete.png", animations: "disabled" });
  });

  await test.step("16. replaying the same credential fails", async () => {
    await page.getByRole("button", { name: /scan next student/i }).click();
    await page.getByLabel(/enter the pickup code/i).fill(code);
    await page.getByRole("button", { name: /^verify$/i }).click();
    await expect(page.getByText(/do not hand over any parcel/i)).toBeVisible();
  });

  await test.step("17. both dashboards show the final collected state", async () => {
    await student.reload();
    await expect(student.getByRole("button", { name: new RegExp(`^${TRACKING} `) })).toBeVisible();
    await expect(student.getByRole("button", { name: /show pickup qr/i })).toHaveCount(0);
    await expect(student.getByText(/collected/i).first()).toBeVisible();
    await go(page, /^(all parcels|parcels)$/i);
    await page.waitForURL(/\/staff\/parcels/);
    await page.reload();
    await expect(page.getByRole("main")).toBeVisible();
    await page.goto("/staff/collections");
    await expect(page.getByRole("heading", { name: /collections/i })).toBeVisible();
    await expect(page.getByText(TRACKING).first()).toBeVisible();
    await page.goto("/staff/activity");
    await expect(page.getByRole("heading", { name: /activity/i })).toBeVisible();
  });

  await test.step("18. PostgreSQL records prove one committed handover and released storage", async () => {
    const { Pool } = await import("pg");
    const pool = new Pool({ connectionString: process.env.POSTGRES_STAGING_URL });
    const parcel = await pool.query("SELECT status, storage_location_id FROM parcels WHERE tracking_number=$1", [TRACKING]);
    const handovers = await pool.query("SELECT count(*)::int AS count FROM handover_records h JOIN parcels p ON p.id=h.parcel_id WHERE p.tracking_number=$1", [TRACKING]);
    const credential = await pool.query("SELECT redeemed_at IS NOT NULL AS redeemed, token_hash, token_ciphertext FROM pickup_credentials WHERE parcel_id=(SELECT id FROM parcels WHERE tracking_number=$1) ORDER BY issued_at DESC LIMIT 1", [TRACKING]);
    await pool.end();
    expect(parcel.rows[0]).toMatchObject({ status: "collected", storage_location_id: null });
    expect(handovers.rows[0].count).toBe(1);
    expect(credential.rows[0].redeemed).toBe(true);
    expect(credential.rows[0].token_ciphertext).toBeNull();
    expect(credential.rows[0].token_hash).toMatch(/^[a-f0-9]{64}$/);
  });

  await studentContext.close();
});

test("PostgreSQL staging administrator storage workflow", async ({ page }) => {
  await signIn(page, "/staff/login", "admin@synthetic.invalid");
  await expect(page).toHaveURL(/\/staff$/);
  await page.goto("/staff/admin/storage");
  await expect(page.getByRole("heading", { name: "Storage", exact: true })).toBeVisible();
  await expect(page.getByText(/locations/i).first()).toBeVisible();

  await page.getByLabel("Collection centre").selectOption("cc");
  await expect(page.getByRole("heading", { name: "Add storage" })).toBeVisible();
  await page.getByLabel("Rack", { exact: true }).fill("Z");
  await page.getByLabel("Level", { exact: true }).fill("3");
  await page.getByLabel("Capacity (parcels)").fill("7");
  await page.getByRole("button", { name: /add shared shelf/i }).click();
  await expect(page.getByText(/shared shelf created/i)).toBeVisible();
  await expect(page.getByText(/Z-03/i).first()).toBeVisible();

  const shared = page.locator("tr").filter({ hasText: "Z-03-shared" }).first();
  await shared.getByRole("button", { name: /edit/i }).click();
  await shared.getByLabel("Capacity").fill("8");
  await shared.getByRole("button", { name: "Save" }).click();
  await expect(page.getByText(/updated/i).first()).toBeVisible();
  await expect(page.locator("tr").filter({ hasText: "Z-03-shared" }).getByText(/of 8/)).toBeVisible();
  await page.reload();
  await expect(page.locator("tr").filter({ hasText: "Z-03-shared" }).getByText(/of 8/)).toBeVisible();

  for (const width of [320, 390, 430]) {
    await page.setViewportSize({ width, height: 844 });
    await page.screenshot({ path: `review-artifacts/postgres-admin-storage-${width}.png`, fullPage: true, animations: "disabled" });
  }
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.screenshot({ path: "review-artifacts/postgres-admin-storage-desktop.png", fullPage: true, animations: "disabled" });

  const { Pool } = await import("pg");
  const pool = new Pool({ connectionString: process.env.POSTGRES_STAGING_URL });
  const location = await pool.query("SELECT rack, level, capacity FROM storage_locations WHERE collection_centre_id='cc' AND rack='Z' AND level=3");
  const updated = await pool.query("SELECT capacity FROM storage_locations WHERE id='cc:Z-03-shared'");
  const audit = await pool.query("SELECT count(*)::int AS count, metadata FROM audit_events WHERE actor_id='adm' AND action='storage.updated' AND entity_id='cc:Z-03-shared' GROUP BY metadata ORDER BY count DESC LIMIT 1");
  await pool.end();
  expect(location.rows[0]).toMatchObject({ rack: "Z", level: 3, capacity: 8 });
  expect(updated.rows[0].capacity).toBe(8);
  expect(audit.rows[0].count).toBeGreaterThan(0);
  expect(audit.rows[0].metadata).toMatchObject({ before: { capacity: 7 }, after: { capacity: 8 } });
});

test("PostgreSQL staging staff hold, shelf search and release workflow", async ({ page, request }) => {
  await signIn(page, "/staff/login", "staff@synthetic.invalid");
  await expect(page).toHaveURL(/\/staff$/);
  await page.goto("/staff/register");
  await page.getByRole("textbox", { name: "Tracking number" }).fill(HOLD_TRACKING);
  await page.getByLabel("Courier").selectOption("Other");
  // The ID printed on the label identifies the student; the server checks it.
  await page.getByRole("textbox", { name: "ID on label (optional)" }).fill("SYN-1");
  await expect(page.locator('[data-match="verified"]')).toContainText("Synthetic Student");
  await page.getByRole("button", { name: "Register & Notify" }).click();
  await expect(page.getByText("Saved · Synthetic Student")).toBeVisible();
  await page.getByRole("link", { name: "Open", exact: true }).click();
  await page.getByRole("button", { name: /start processing/i }).click();
  const markReady = page.getByRole("button", { name: /mark ready/i });
  for (const name of [/recipient matches/i, /shelf location is correct/i, /parcel is on the shelf/i]) await page.getByRole("checkbox", { name }).check();
  await markReady.click();
  await expect(page.getByText(/marked ready/i).first()).toBeVisible();
  // The recommender chooses the shelf (earlier tests may have added shelves), so record what was actually assigned.
  const { Pool: ReadyPool } = await import("pg");
  const readyPool = new ReadyPool({ connectionString: process.env.POSTGRES_STAGING_URL });
  const assigned = (await readyPool.query("SELECT storage_location_id FROM parcels WHERE tracking_number=$1", [HOLD_TRACKING])).rows[0].storage_location_id as string;
  const shelf = (await readyPool.query("SELECT rack,level,slot FROM storage_locations WHERE id=$1", [assigned])).rows[0] as { rack: string; level: number; slot: number | null };
  const two = (n: number) => String(n).padStart(2, "0");
  const shelfName = `${shelf.rack}-${two(shelf.level)}${shelf.slot ? `-${two(shelf.slot)}` : ""}`;
  await readyPool.end();
  expect(assigned).toBeTruthy();

  await page.goto("/staff/parcels");
  const search = page.getByRole("searchbox", { name: /search parcels/i });
  await search.fill(HOLD_TRACKING);
  await expect(page.getByRole("button", { name: new RegExp(`Open parcel ${HOLD_TRACKING}`) })).toBeVisible();
  await page.getByRole("button", { name: new RegExp(`Open parcel ${HOLD_TRACKING}`) }).click();
  await expect(page.getByText(HOLD_TRACKING)).toBeVisible();

  await page.getByRole("button", { name: /place on hold/i }).click();
  const confirmHold = page.getByRole("button", { name: /confirm hold/i });
  await expect(confirmHold).toBeDisabled();
  await page.getByLabel("Note").fill("Shelf checked twice; parcel packaging was not found by staff.");
  await confirmHold.click();
  await expect(page.getByText(/on hold/i).first()).toBeVisible();
  await page.reload();
  await expect(page.locator("main").getByText("On hold", { exact: true }).last()).toBeVisible();
  await expect(page.locator("main").getByText(shelfName, { exact: true }).filter({ visible: true }).first()).toBeVisible();
  for (const width of [320, 390, 430]) {
    await page.setViewportSize({ width, height: 844 });
    await page.screenshot({ path: `review-artifacts/postgres-hold-${width}.png`, fullPage: true, animations: "disabled" });
  }

  await page.getByPlaceholder(/where did you search/i).fill("Checked shelf A-01 and adjacent slots with staff initials TS.");
  await page.getByRole("button", { name: /still missing/i }).click();
  await expect(page.getByText(/search attempt recorded/i)).toBeVisible();
  await page.getByRole("button", { name: /release hold/i }).click();
  await expect(page.getByText(/released back to processing/i)).toBeVisible();
  await expect(page.getByText(/processing/i).first()).toBeVisible();

  const { Pool } = await import("pg");
  const pool = new Pool({ connectionString: process.env.POSTGRES_STAGING_URL });
  const parcel = await pool.query("SELECT id,status,storage_location_id,hold_reason,hold_note FROM parcels WHERE tracking_number=$1", [HOLD_TRACKING]);
  const events = await pool.query("SELECT event_type,metadata FROM parcel_events WHERE parcel_id=$1 ORDER BY created_at", [parcel.rows[0].id]);
  const credential = await pool.query("SELECT revoked_at IS NOT NULL AS revoked FROM pickup_credentials WHERE parcel_id=$1", [parcel.rows[0].id]);
  const audit = await pool.query("SELECT action FROM audit_events WHERE entity_id=$1 ORDER BY created_at", [parcel.rows[0].id]);
  await pool.end();
  // Hold and release keep the parcel on the shelf it was physically assigned to.
  expect(parcel.rows[0]).toMatchObject({ status: "processing", storage_location_id: assigned, hold_reason: null, hold_note: null });
  expect(events.rows.map((row) => row.event_type)).toEqual(expect.arrayContaining(["parcel.hold", "parcel.shelf_search", "parcel.hold_released"]));
  expect(credential.rows[0]?.revoked).toBe(true);
  expect(audit.rows.map((row) => row.action)).toEqual(expect.arrayContaining(["parcel.hold", "parcel.shelf_search", "parcel.hold_released"]));

  // Rest of the lifecycle through the real API: Processing → Ready → Collected, with invalid transitions refused.
  const api = `http://127.0.0.1:${process.env.STAGING_PORT ?? "4710"}/api`;
  const bearer = async (email: string) => ({ authorization: `Bearer ${(await (await request.post(`${api}/auth/login`, { data: { email, password: "synthetic-pass" } })).json()).token}` });
  const staff = await bearer("staff@synthetic.invalid"), student = await bearer("syn-1@student.synthetic.invalid");
  const id = parcel.rows[0].id as string;
  expect((await request.post(`${api}/staff/parcels/${id}/release`, { headers: staff })).ok()).toBe(false);          // not on hold
  expect((await request.post(`${api}/student/parcels/${id}/credential`, { headers: student, data: {} })).ok()).toBe(false); // not ready yet
  expect((await request.post(`${api}/staff/parcels/${id}/ready`, { headers: staff, data: { studentConfirmed: true, locationConfirmed: true, physicallyPresent: true } })).ok()).toBe(true);
  const code = (await (await request.post(`${api}/student/parcels/${id}/credential`, { headers: student, data: {} })).json()).credential.code as string;
  expect((await request.post(`${api}/staff/pickup/verify`, { headers: staff, data: { code } })).ok()).toBe(true);
  expect((await request.post(`${api}/staff/pickup/confirm`, { headers: staff, data: { code, identityConfirmed: true, identityMethod: "student_id_card" } })).ok()).toBe(true);
  expect((await request.post(`${api}/staff/pickup/confirm`, { headers: staff, data: { code, identityConfirmed: true, identityMethod: "student_id_card" } })).status()).toBe(409);
  expect((await request.post(`${api}/staff/parcels/${id}/hold`, { headers: staff, data: { reason: "missing", note: "After collection — must be refused." } })).ok()).toBe(false);
  const after = new Pool({ connectionString: process.env.POSTGRES_STAGING_URL });
  const final = await after.query("SELECT status,storage_location_id FROM parcels WHERE id=$1", [id]);
  const lifecycle = await after.query("SELECT event_type FROM parcel_events WHERE parcel_id=$1 ORDER BY created_at", [id]);
  await after.end();
  expect(final.rows[0]).toEqual({ status: "collected", storage_location_id: null });
  // Registered → Ready → On hold → Released → Ready → Collected, in that order.
  const order = lifecycle.rows.map((r) => r.event_type as string).filter((t) => ["parcel.registered", "parcel.ready", "parcel.hold", "parcel.hold_released", "pickup.collected"].includes(t));
  expect(order).toEqual(["parcel.registered", "parcel.ready", "parcel.hold", "parcel.hold_released", "parcel.ready", "pickup.collected"]);
});

test("staging sessions survive reloads, are HttpOnly, CSRF-protected, revocable and expire", async ({ browser, page }) => {
  // 1. Reload and direct navigation keep the session.
  await signIn(page, "/staff/login", "staff@synthetic.invalid");
  await expect(page).toHaveURL(/\/staff$/);
  await page.reload();
  await expect(page.getByRole("main")).toBeVisible();
  await expect(page).toHaveURL(/\/staff$/);
  await page.goto("/staff/parcels");
  await expect(page.locator("main h1").first()).toBeVisible();
  await expect(page).toHaveURL(/\/staff\/parcels/);

  // 2. The token is only in an HttpOnly cookie: not readable by scripts, not in web storage.
  const cookies = await page.context().cookies();
  const session = cookies.find((c) => c.name === "unimail_session")!;
  expect(session).toMatchObject({ httpOnly: true, sameSite: "Lax", path: "/" });
  const visible = await page.evaluate(() => [document.cookie, JSON.stringify(localStorage), JSON.stringify(sessionStorage)].join("|"));
  expect(visible).not.toContain(session.value);
  expect(visible).not.toContain("unimail_session");

  // 3. State-changing cookie requests without the CSRF header are refused.
  const forged = await page.evaluate(async () => (await fetch("/api/staff/parcels", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ trackingNumber: "CSRFTEST001" }) })).status);
  expect(forged).toBe(403);

  // 4. A student session can't use staff operations.
  const studentCtx = await browser.newContext({ ...test.info().project.use });
  const student = await studentCtx.newPage();
  await signIn(student, "/student/login", "syn-1@student.synthetic.invalid");
  await expect(student).toHaveURL(/\/student$/);
  const crossRole = await student.evaluate(async () => {
    const csrf = document.cookie.split("; ").find((c) => c.startsWith("unimail_csrf="))?.split("=")[1] ?? "";
    return (await fetch("/api/staff/pickup/verify", { method: "POST", headers: { "content-type": "application/json", "x-csrf-token": decodeURIComponent(csrf) }, body: JSON.stringify({ code: "UM-AAAA-AAAA" }) })).status;
  });
  expect(crossRole).toBe(403);
  await studentCtx.close();

  // 5. Logout revokes the session server-side; replaying the old cookie fails.
  await go(page, /^(work queue|queue)$/i);
  await page.getByRole("button", { name: /account and more/i }).click();
  await page.getByRole("dialog").getByRole("button", { name: /sign out/i }).click();
  await expect(page).toHaveURL(/\/staff\/login/);
  expect((await page.context().cookies()).find((c) => c.name === "unimail_session")).toBeUndefined();
  const replay = await page.request.get("/api/snapshot", { headers: { cookie: `unimail_session=${session.value}` } });
  expect(replay.status()).toBe(401);
  await page.goto("/staff");
  await expect(page).toHaveURL(/\/staff\/login/);

  // 6. A session that expires on the server is refused on the next load.
  await signIn(page, "/staff/login", "staff@synthetic.invalid");
  await expect(page).toHaveURL(/\/staff$/);
  const { Pool } = await import("pg");
  const pool = new Pool({ connectionString: process.env.POSTGRES_STAGING_URL });
  await pool.query("UPDATE legacy_auth_sessions SET expires_at = now() - interval '1 second'");
  await pool.end();
  await page.reload();
  await expect(page).toHaveURL(/\/staff\/login/);
});
