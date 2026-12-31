import { expect, test, type Page } from "@playwright/test";

/** What the browser itself refuses (Content-Security-Policy) or fetches from elsewhere. */
function watch(page: Page) {
  const refused: string[] = [], outside: string[] = [];
  page.on("console", (m) => { if (/Content Security Policy|Refused to/i.test(m.text())) refused.push(m.text()); });
  page.on("request", (r) => { if (!/^(data|blob):/.test(r.url()) && !["localhost", "127.0.0.1"].includes(new URL(r.url()).hostname)) outside.push(r.url()); });
  return { refused, outside };
}

test("every page carries the security headers and a nonce of its own", async ({ request }) => {
  const nonces = new Set<string>();
  for (const path of ["/", "/login", "/student/forgot-password", "/staff", "/does-not-exist"]) {
    const headers = (await request.get(path)).headers();
    const policy = headers["content-security-policy"];
    expect(policy, path).toContain("frame-ancestors 'none'");
    expect(policy).not.toMatch(/script-src[^;]*'unsafe-(inline|eval)'/);
    nonces.add(/'nonce-([^']+)'/.exec(policy)![1]);
    expect(headers["x-content-type-options"]).toBe("nosniff");
    expect(headers["x-frame-options"]).toBe("DENY");
    expect(headers["x-powered-by"]).toBeUndefined();
  }
  expect(nonces.size).toBe(5);
});

test("the policy stops a script the server didn't write", async ({ page }) => {
  await page.goto("/login");
  const ran = await page.evaluate(async () => {
    const div = document.createElement("div");
    div.innerHTML = `<img src="/missing.png" onerror="window.__injected = true">`;
    document.body.append(div);
    await new Promise((r) => setTimeout(r, 500));
    return (window as { __injected?: boolean }).__injected ?? false;
  });
  expect(ran).toBe(false);
});

test("forgotten password: reached from sign-in, same answer for every address, incomplete links explained", async ({ page }) => {
  const seen = watch(page);
  await page.goto("/student/login");
  await page.getByRole("link", { name: "Forgot password?" }).click();
  await expect(page).toHaveURL(/\/student\/forgot-password$/);
  await page.getByLabel("University email").fill("nobody@student.campus.example");
  await page.getByRole("button", { name: "Send reset link" }).click();
  await expect(page.getByRole("main").getByRole("status")).toContainText(/if an account exists/i);
  await page.goto("/reset-password");
  await expect(page.getByText("This link is incomplete.")).toBeVisible();
  await page.goto("/reset-password?token=not-a-real-token-0000000000000000");
  await page.getByLabel("New password").fill("A-new-password-1");
  await page.getByRole("button", { name: "Update password" }).click();
  await expect(page.getByRole("main").getByRole("alert")).toContainText(/invalid or has expired/i);
  await page.goto("/staff/forgot-password");
  await expect(page.getByRole("heading", { name: "Forgot password?" })).toBeVisible();
  expect(seen).toEqual({ refused: [], outside: [] });
});

test("reading a label uses only files from this site", async ({ page, context }) => {
  test.setTimeout(120_000);
  const label = await context.newPage();
  await label.setViewportSize({ width: 900, height: 620 });
  await label.setContent(`<body style="font:34px Arial;background:#fff;padding:50px;line-height:1.7">DHL eCommerce<br>Tracking<br>MYDHL48812346<br>Deliver to<br>Nur Aina Sofea<br>2023456789</body>`);
  const photo = await label.screenshot();
  await label.close();
  const seen = watch(page);
  await page.goto("/staff/login");
  await page.getByLabel("University email address").fill("rahman@campus.example");
  await page.getByRole("textbox", { name: "Mail2Go password" }).fill("unimail-demo");
  await page.getByRole("button", { name: "Sign in with password" }).click();
  await expect(page).toHaveURL(/\/staff$/);
  await page.goto("/staff/register");
  await page.locator('input[type="file"]').first().setInputFiles({ name: "label.png", mimeType: "image/png", buffer: photo });
  await expect(page.getByText("Label details found")).toBeVisible({ timeout: 90_000 });
  await expect(page.getByLabel(/tracking number/i).first()).toHaveValue("MYDHL48812346");
  expect(seen).toEqual({ refused: [], outside: [] });
});
