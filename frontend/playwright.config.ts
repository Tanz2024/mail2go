import { defineConfig, devices } from "@playwright/test";
import { englishStorage, localOnly } from "./playwright.shared";

/**
 * Demo simulator browser tests (/demo/*, in-browser mock data — no live records).
 * Own port and never an already-running server: a stale `next start` on 3100 must not be tested by
 * mistake. Override with DEMO_E2E_PORT. PostgreSQL browser suites have their own configs and runners.
 */
const PORT = Number(process.env.DEMO_E2E_PORT ?? 3150);
const WEB = `http://localhost:${PORT}`;

export default defineConfig({
  testDir: "./e2e",
  testMatch: /(?:demo-flow|fast-intake-verification)\.spec\.ts/,
  fullyParallel: false,
  use: { baseURL: WEB, storageState: englishStorage(WEB), launchOptions: localOnly, trace: "retain-on-failure" },
  projects: [
    { name: "mobile", use: { ...devices["Pixel 7"] } },
    { name: "desktop", use: { ...devices["Desktop Chrome"] } },
  ],
  webServer: {
    // The demo gate is decided when pages are built, so this run builds its own demo-enabled copy
    // (separate distDir) instead of reusing the normal production build.
    command: `npm run -s ocr:assets && npx next build frontend && npx next start frontend -p ${PORT}`,
    cwd: "..",
    url: `${WEB}/demo`,
    env: { UNIMAIL_DEMO_DEPLOYMENT: "true", NEXT_DIST_DIR: ".next-demo-e2e" },
    reuseExistingServer: false,
    timeout: 360_000,
  },
});
