import { expect, test } from "@playwright/test";

const CSV = [
  "tracking_number,courier,size,student_id,name,notes",
  "E2EIMPORT00001,Pos Laju,S,2023456789,,",
  "E2EIMPORT00002,Ninja Van,M,,Daniel Lim Wei Jie,",
  "E2EIMPORT00003,Pos Laju,S,,Mystery Recipient,",
  "MY123456789,Pos Laju,S,2023456789,,",
  "BAD,Pos Laju,S,2023456789,,",
].join("\n");

test("staff upload a CSV, review the preview, import, and find exceptions", async ({ page }) => {
  await page.goto("/staff/login?next=/staff/import");
  await page.fill("#email", "rahman@campus.example");
  await page.fill("#password", "unimail-demo");
  await page.click("button[type=submit]");
  await page.waitForURL((u) => u.pathname === "/staff/import");

  await expect(page.getByRole("link", { name: "Import" }).first()).toHaveAttribute("aria-current", "page");
  await page.setInputFiles("#csv-file", { name: "manifest.csv", mimeType: "text/csv", buffer: Buffer.from(CSV) });

  await expect(page.getByText("Nothing has been saved yet")).toBeVisible();
  const card = (label: string) => page.getByRole("button", { name: new RegExp(`^\\d+ ${label}`) });
  await expect(card("Matched")).toContainText("1");
  // A name alone never proves the recipient, even when only one student has it: that row needs a person.
  await expect(card("Exception")).toContainText("2");
  await expect(card("Duplicate")).toContainText("1");
  await expect(card("Invalid")).toContainText("1");
  await expect(page.getByText("Already registered")).toBeVisible();
  await expect(page.getByText(/no student named "Mystery Recipient"/)).toBeVisible();

  await card("Invalid").click();
  await expect(page.getByRole("cell", { name: /BAD/ })).toBeVisible();
  await expect(page.getByRole("cell", { name: /E2EIMPORT00001/ })).toHaveCount(0);

  await page.getByRole("button", { name: "Import 3 parcels" }).click();
  await expect(page.getByText("Import complete").first()).toBeVisible();

  await page.getByRole("link", { name: "Review 2 exceptions" }).click();
  await page.waitForURL(/filter=exceptions/);
  await expect(page.getByText("E2EIMPORT00002").first()).toBeVisible();
  await expect(page.getByText("E2EIMPORT00003").first()).toBeVisible();
});

test("a malformed file shows an error and saves nothing", async ({ page }) => {
  await page.goto("/staff/login?next=/staff/import");
  await page.fill("#email", "rahman@campus.example");
  await page.fill("#password", "unimail-demo");
  await page.click("button[type=submit]");
  await page.waitForURL((u) => u.pathname === "/staff/import");
  await page.setInputFiles("#csv-file", { name: "bad.csv", mimeType: "text/csv", buffer: Buffer.from("courier\nPos Laju") });
  await expect(page.getByText(/tracking number column/)).toBeVisible();
  await expect(page.getByText("Nothing has been saved yet")).toHaveCount(0);
});
