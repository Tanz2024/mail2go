import { defineConfig, devices } from "@playwright/test";
import { englishStorage, localOnly } from "./playwright.shared";

/** UI checks (tour, account menus, responsive layout) on the demo routes only — no live records. */
const WEB = "http://localhost:3330";

export default defineConfig({
  testDir: "./e2e",
  testMatch: /ui-tour-account\.spec\.ts/,
  fullyParallel: false,
  workers: 1,
  timeout: 120_000,
  expect: { timeout: 15_000 },
  use: { baseURL: WEB, storageState: englishStorage(WEB), launchOptions: localOnly, trace: "retain-on-failure" },
  projects: [
    { name: "mobile-390", use: { ...devices["Pixel 7"], viewport: { width: 390, height: 844 } } },
    { name: "desktop-1440", use: { ...devices["Desktop Chrome"], viewport: { width: 1440, height: 900 } } },
  ],
  webServer: {
    command: "npm run -s ocr:assets && npx next build frontend && npx next start frontend -p 3330",
    cwd: "..",
    url: WEB,
    env: { UNIMAIL_DEMO_DEPLOYMENT: "true", NEXT_DIST_DIR: ".next-ui" },
    reuseExistingServer: false,
    timeout: 240_000,
  },
});
