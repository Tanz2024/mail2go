import { expect, request, test, type Browser, type Page } from "@playwright/test";

/**
 * Proxy collection across two separate browsers (student and staff), using the
 * real UI on both sides and the real API. Live updates arrive through the normal
 * polling loop — no reloads.
 */

const API = "http://127.0.0.1:4002/api";
const PASSWORD = "unimail-demo";
const AINA = "2023456789@student.campus.example";
const STAFF = "rahman@campus.example";

async function readyParcelForAina() {
  const ctx = await request.newContext({ baseURL: `${API}/` });
  const { token } = await (await ctx.post("auth/login", { data: { email: STAFF, password: PASSWORD } })).json();
  const h = { authorization: `Bearer ${token}` };
  const tracking = `PXE${Date.now().toString().slice(-8)}`;
  const reg = await (await ctx.post("staff/parcels", { headers: h, data: { trackingNumber: tracking, courier: "Pos Laju", size: "S", studentId: "stu-aina", labelName: "Aina", collectionCentreId: "centre-angsana" } })).json();
  const id = reg.value.parcel.id;
  const free = reg.snapshot.locations.find((l: { collectionCentreId: string; parcelId: string | null }) => l.collectionCentreId === "centre-angsana" && !l.parcelId);
  await ctx.post(`staff/parcels/${id}/storage`, { headers: h, data: { locationId: free.id } });
  await ctx.post(`staff/parcels/${id}/processing`, { headers: h });
  await ctx.post(`staff/parcels/${id}/ready`, { headers: h, data: { studentConfirmed: true, locationConfirmed: true, physicallyPresent: true } });
  const s = await request.newContext({ baseURL: `${API}/` });
  const st = await (await s.post("auth/login", { data: { email: AINA, password: PASSWORD } })).json();
  const snap = await (await s.get("snapshot", { headers: { authorization: `Bearer ${st.token}` } })).json();
  const qr = snap.snapshot.credentials.find((c: { parcelId: string; revokedAt?: string; redeemedAt?: string }) => c.parcelId === id && !c.revokedAt && !c.redeemedAt).code;
  return { tracking, qr };
}

async function signedIn(browser: Browser, email: string, path: string, clock = false): Promise<Page> {
  const context = await browser.newContext({ viewport: { width: 390, height: 843 }, hasTouch: true, isMobile: true });
  const page = await context.newPage();
  if (clock) await page.clock.install();
  await page.goto(`${path}/login?next=${path}`);
  await page.fill("#email", email);
  await page.fill("#password", PASSWORD);
  await page.click("button[type=submit]");
  await page.waitForURL((u) => u.pathname === path);
  return page;
}

test("student requests → staff approves → student sees code live → collector handover → student sees Collected", async ({ browser }) => {
  const { tracking, qr } = await readyParcelForAina();

  // --- Student browser: request permission
  const student = await signedIn(browser, AINA, "/student", true);
  const panel = student.locator("section[aria-labelledby=proxy-heading]");
  await panel.getByRole("button", { name: "Let someone else collect" }).click();
  await panel.getByLabel("Select your parcel").selectOption({ label: tracking });
  await panel.getByLabel("Name of person collecting").fill("Siti Aminah");
  await panel.getByRole("button", { name: "Request approval" }).click();
  await expect(panel.getByText("Request sent for staff approval.")).toBeVisible();
  const row = panel.locator("li", { hasText: tracking });
  await expect(row.getByText("Waiting for staff approval")).toBeVisible();

  // --- Staff browser (separate session): approve
  const staff = await signedIn(browser, STAFF, "/staff");
  await staff.goto("/staff/proxy-requests");
  const req = staff.locator("li", { hasText: tracking });
  await expect(req.getByText("Siti Aminah")).toBeVisible();
  await expect(req.getByText(/^UM-/)).toHaveCount(0); // staff never see the code
  await req.getByRole("button", { name: "Approve" }).click();
  await expect(req.getByText("Approved")).toBeVisible();

  // --- Student browser: status updates on the next poll, no reload
  await student.clock.runFor(31_000);
  await expect(row.getByText("Approved")).toBeVisible();
  const code = (await row.locator(".font-mono.text-\\[18px\\]").textContent())!.trim();
  expect(code).toMatch(/^UM-/);

  // --- Staff browser: someone else collects with the code
  await staff.goto("/staff/scan");
  await staff.fill("#manual", qr);
  await staff.getByRole("button", { name: "Verify" }).click();
  await staff.getByRole("button", { name: "Someone else" }).click();
  await expect(staff.getByTestId("approved-collector")).toHaveText("Siti Aminah");
  await staff.fill("#proxy-reference", "UM-WRONG-CODE");
  await staff.getByText("I checked the collector's photo ID matches").click();
  await staff.getByRole("button", { name: "Confirm handover" }).click();
  await expect(staff.getByText(/approval code doesn't match/)).toBeVisible();
  await staff.fill("#proxy-reference", code);
  await staff.getByRole("button", { name: "Confirm handover" }).click();
  await expect(staff.getByRole("heading", { name: "Handover complete" })).toBeVisible();
  await expect(staff.getByText(/collected by Siti Aminah/)).toBeVisible();

  // --- Student browser: shows Collected without reloading
  await student.clock.runFor(31_000);
  await expect(row.getByText("Collected", { exact: true })).toBeVisible();
  await expect(row.getByText(code)).toHaveCount(0);
});

test("student can cancel a pending request; staff see it as cancelled", async ({ browser }) => {
  const { tracking } = await readyParcelForAina();
  const student = await signedIn(browser, AINA, "/student");
  const panel = student.locator("section[aria-labelledby=proxy-heading]");
  await panel.getByRole("button", { name: "Let someone else collect" }).click();
  await panel.getByLabel("Select your parcel").selectOption({ label: tracking });
  await panel.getByLabel("Name of person collecting").fill("Changed Mind");
  await panel.getByRole("button", { name: "Request approval" }).click();
  const row = panel.locator("li", { hasText: tracking });
  await row.getByRole("button", { name: "Cancel permission" }).click();
  await row.getByRole("button", { name: "Yes, cancel" }).click();
  await expect(row.getByText("Cancelled")).toBeVisible();

  const staff = await signedIn(browser, STAFF, "/staff");
  await staff.goto("/staff/proxy-requests");
  const req = staff.locator("li", { hasText: tracking });
  await expect(req.getByText("Cancelled by student")).toBeVisible();
  await expect(req.getByRole("button", { name: "Approve" })).toHaveCount(0);
});
