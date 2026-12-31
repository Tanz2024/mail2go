import { defineConfig, devices } from "@playwright/test";
import { englishStorage, localOnly } from "./playwright.shared";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/** Full-stack browser tests: real API on a fresh SQLite file + Next dev server pointed at it. */
const db = join(mkdtempSync(join(tmpdir(), "unimail-e2e-")), "db.sqlite");
const API = "http://127.0.0.1:4002/api";
const WEB = "http://localhost:3300";

export default defineConfig({
  testDir: "./e2e-api",
  fullyParallel: false,
  workers: 1,
  timeout: 90_000,
  expect: { timeout: 20_000 },
  use: { baseURL: WEB, storageState: englishStorage(WEB), launchOptions: localOnly, trace: "retain-on-failure" },
  projects: [{ name: "desktop", use: { ...devices["Desktop Chrome"] } }],
  webServer: [
    {
      command: "npm run api:build && node backend/dist/backend/src/main.js",
      cwd: "..",
      url: `${API}/health`,
      env: { API_PORT: "4002", UNIMAIL_DB: db, UNIMAIL_SEED_PASSWORD: "unimail-demo", UNIMAIL_MAIL_INTERVAL_MS: "300", UNIMAIL_WEB_ORIGINS: WEB },
      reuseExistingServer: false,
      timeout: 120_000,
    },
    {
      command: "npm run -s ocr:assets && npx next build frontend && npx next start frontend -p 3300",
      cwd: "..",
      url: WEB,
      // The web app proxies /api to the test API, as in production (cookie sessions are first-party).
      env: { API_PROXY_TARGET: "http://127.0.0.1:4002", NEXT_DIST_DIR: ".next-e2e", UNIMAIL_DEMO_DEPLOYMENT: "true" },
      reuseExistingServer: false,
      timeout: 360_000,
    },
  ],
});
