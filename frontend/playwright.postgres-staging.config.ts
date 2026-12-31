import { defineConfig, devices } from "@playwright/test";
import { englishStorage, localOnly } from "./playwright.shared";

/**
 * PostgreSQL staging browser run (see scripts/postgres-staging-browser-test.sh,
 * which owns the disposable database and the staging API process).
 * production build of the web app, proxying /api to the staging API.
 */
const WEB = "http://localhost:3320";
const productionServer = process.env.POSTGRES_BROWSER_SERVER === "start";

export default defineConfig({
  testDir: "./e2e",
  testMatch: /postgres-(staging|recipient|delivery)\.spec\.ts/,
  fullyParallel: false,
  workers: 1,
  timeout: 120_000,
  expect: { timeout: 20_000 },
  use: { baseURL: WEB, storageState: englishStorage(WEB), launchOptions: localOnly, trace: "retain-on-failure" },
  projects: [
    { name: "pixel-7", use: { ...devices["Pixel 7"] } },
    // The recipient workflow also runs at iPhone size and on a desktop screen (Chromium for all).
    { name: "iphone-13", testMatch: /postgres-(recipient|delivery)\.spec\.ts/, use: { ...devices["iPhone 13"], browserName: "chromium", defaultBrowserType: "chromium" } },
    { name: "desktop-1440", testMatch: /postgres-(recipient|delivery)\.spec\.ts/, use: { ...devices["Desktop Chrome"], viewport: { width: 1440, height: 900 } } },
  ],
  webServer: {
    command: productionServer ? "npm run start -- -p 3320" : "npm run -s ocr:assets && npx next build frontend && npx next start frontend -p 3320",
    // Relative to this config file (frontend/): both commands run from the repository root.
    cwd: "..",
    url: WEB,
    env: { API_PROXY_TARGET: `http://127.0.0.1:${process.env.STAGING_PORT ?? "4710"}`, NEXT_PUBLIC_UNIMAIL_POSTGRES_STAGING: "true", NEXT_DIST_DIR: ".next-pg-staging" },
    reuseExistingServer: false,
    timeout: 240_000,
  },
});
