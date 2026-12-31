import { devices, expect, test, type Page } from "@playwright/test";

const phone = (({ defaultBrowserType: _b, ...r }) => (void _b, r))(devices["iPhone 13"]);

async function signIn(page: Page) {
  await page.goto("/staff/login?next=/staff");
  await page.fill("#email", "rahman@campus.example");
  await page.fill("#password", "unimail-demo");
  await page.click("button[type=submit]");
  await page.waitForURL((u) => u.pathname === "/staff");
}

/** Each staff page in BM: path → its BM heading. */
const PAGES: [string, RegExp][] = [
  ["", /^Selamat (pagi|petang|malam)/],
  ["/register", /^Tambah bungkusan$/],
  ["/scan", /^Ambil$/],
  ["/parcels", /^Bungkusan$/],
  ["/collections", /^Pengambilan$/],
  ["/activity", /^Aktiviti$/],
  ["/import", /^Import bungkusan$/],
];

test.describe("phone", () => {
  test.use(phone);

  test("BM switches every staff page and stays after reload", async ({ page }) => {
    await signIn(page);
    // On phones the language switch lives in the account sheet.
    await page.getByRole("button", { name: "Account and more" }).click();
    await page.getByRole("dialog", { name: "More staff tools" }).getByRole("button", { name: "BM" }).click();
    await page.keyboard.press("Escape");
    const tabs = page.getByRole("navigation", { name: "Tugas kakitangan" });
    await expect(tabs.getByRole("link", { name: "Tugas" })).toBeVisible();
    await expect(tabs.getByRole("link", { name: "Tambah" })).toBeVisible();
    await expect(tabs.getByRole("link", { name: "Ambil" })).toBeVisible();
    await expect(tabs.getByRole("link", { name: "Bungkusan" })).toBeVisible();
    await expect(page.getByRole("heading", { name: "Tugas kakitangan" })).toBeVisible();

    for (const [path, heading] of PAGES) {
      await page.goto(`/staff${path}`);
      await expect(page.locator("main h1").first()).toHaveText(heading);
    }
    // Key actions on the busiest screens
    await page.goto("/staff/register");
    await expect(page.getByRole("button", { name: "Imbas kod bar" })).toBeVisible();
    await expect(page.getByRole("button", { name: "Simpan & imbas seterusnya" })).toBeVisible();
    await expect(page.getByText("Tukar rak")).toBeVisible();
    await page.goto("/staff/scan");
    await expect(page.getByText("Atau masukkan kod pengambilan")).toBeVisible();
    await page.fill("#manual", "UM-ZZZZ-ZZZZ");
    await page.getByRole("button", { name: "Sahkan" }).click();
    await expect(page.getByText("Kami tidak dapat mengesahkan kod QR ini", { exact: false })).toBeVisible(); // server message translated
    await page.goto("/staff/parcels?id=p-004");
    await expect(page.getByRole("heading", { name: "Masalah dengan bungkusan ini?" })).toBeVisible();
    await expect(page.getByText(/Rak [A-Z] · Aras \d{2} · Slot \d{2}/).first()).toBeVisible();

    await page.getByRole("button", { name: "Akaun dan lagi" }).click();
    const sheet = page.getByRole("dialog", { name: "Alat kakitangan lain" });
    await expect(sheet.getByRole("link", { name: "Sejarah pengambilan" })).toBeVisible();
    await expect(sheet.getByRole("button", { name: "Log keluar" })).toBeVisible();
    await page.keyboard.press("Escape");

    await page.reload();
    await expect(page.getByRole("heading", { name: "Masalah dengan bungkusan ini?" })).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.lang)).toBe("ms");
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true);

    await page.getByRole("button", { name: "Akaun dan lagi" }).click();
    await page.getByRole("dialog", { name: "Alat kakitangan lain" }).getByRole("button", { name: "EN" }).click();
    await page.keyboard.press("Escape");
    await expect(page.getByRole("heading", { name: "Problem with this parcel?" })).toBeVisible();
  });
});

test("desktop sidebar toggle", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await signIn(page);
  const sidebar = page.locator("aside");
  await sidebar.getByRole("button", { name: "BM", exact: true }).click();
  await expect(sidebar.getByRole("link", { name: "Sejarah pengambilan" })).toBeVisible();
  await expect(sidebar.getByText("Rekod")).toBeVisible();
  await page.goto("/staff/parcels");
  await expect(page.getByRole("columnheader", { name: "Penjejakan" })).toBeVisible();
  await sidebar.getByRole("button", { name: "EN", exact: true }).click();
});
