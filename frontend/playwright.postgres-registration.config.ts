import { defineConfig, devices } from "@playwright/test";
import { englishStorage, localOnly } from "./playwright.shared";

/**
 * PostgreSQL verified-registration browser run (see scripts/postgres-registration-browser-test.sh,
 * which owns the disposable database, API, outbox worker and capture relay).
 * production build of the web app, proxying /api to the staging API.
 */
const WEB = "http://localhost:3322";

export default defineConfig({
  testDir: "./e2e",
  testMatch: /postgres-(registration|sync)\.spec\.ts/,
  fullyParallel: false,
  workers: 1,
  timeout: 120_000,
  expect: { timeout: 20_000 },
  use: { baseURL: WEB, storageState: englishStorage(WEB), launchOptions: localOnly, trace: "retain-on-failure" },
  projects: [{ name: "mobile-390", use: { ...devices["Pixel 7"], viewport: { width: 390, height: 844 } } }],
  webServer: {
    command: "npm run -s ocr:assets && npx next build frontend && npx next start frontend -p 3322",
    cwd: "..",
    url: WEB,
    env: { API_PROXY_TARGET: `http://127.0.0.1:${process.env.STAGING_PORT ?? "4710"}`, NEXT_PUBLIC_UNIMAIL_POSTGRES_STAGING: "true", UNIMAIL_GOOGLE_ENABLED: "false", NEXT_DIST_DIR: ".next-pg-registration" },
    reuseExistingServer: false,
    timeout: 240_000,
  },
});
