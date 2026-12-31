import { readFileSync } from "node:fs";
import { expect, type Page } from "@playwright/test";

/** Isolated runs only: codes arrive at a local stub of the email provider (see the runner script). */
const STAFF_IDS: Record<string, string> = { "staff@synthetic.invalid": "STF-1", "admin@synthetic.invalid": "ADM-1", "supervisor@synthetic.invalid": "SUP-1" };
const mails = (to: string): { text: string }[] => { try { return readFileSync(process.env.MAIL_CAPTURE_FILE!, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l)).filter((m) => (m.to?.[0] ?? m.to) === to && /code is \d{6}/.test(m.text)); } catch { return []; } };

/** Passwordless sign-in exactly as a user does it: email (+ staff ID) → six-digit code from the inbox. */
export async function signIn(page: Page, path: string, email: string) {
  await page.goto(path);
  const before = mails(email).length;
  await page.getByLabel(/university email/i).fill(email);
  await page.getByRole("button", { name: /continue with email otp/i }).click();
  if (STAFF_IDS[email]) {
    await page.getByLabel(/staff id/i).fill(STAFF_IDS[email]);
    await page.getByRole("button", { name: /continue with email otp/i }).click();
  }
  await expect.poll(() => mails(email).length, { timeout: 20_000 }).toBeGreaterThan(before);
  const code = /code is (\d{6})/.exec(mails(email).at(-1)!.text)![1];
  await page.getByLabel(/verification code/i).fill(code);
  await page.waitForURL((u) => !/\/login/.test(u.pathname), { timeout: 30_000 });
}

/** Every captured email to an address (synthetic, isolated runs only). */
export const sentTo = (to: string): { subject: string; text: string }[] => { try { return readFileSync(process.env.MAIL_CAPTURE_FILE!, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l)).filter((m) => (m.to?.[0] ?? m.to) === to); } catch { return []; } };
