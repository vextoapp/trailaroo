import { fileURLToPath } from "node:url";
import { defineConfig, devices } from "@playwright/test";

/** Where the e2e API writes sign-in emails instead of sending them (e2e/auth.ts reads them). */
/** Accounts that publish at once in e2e: one per project and test file, so tests running in parallel never share a sign-in code. */
const STAFF_FILES = ["reviews", "photos", "moderation", "appeals"] as const;
export const staffFor = (project: string, file: (typeof STAFF_FILES)[number]) => `staff-${project}-${file}@example.com`;
const STAFF = ["phone", "desktop"].flatMap((p) => STAFF_FILES.map((f) => staffFor(p, f)));
export const OUTBOX_DIR = fileURLToPath(new URL(".data/e2e-outbox", import.meta.url)); // not test-results/, which Playwright clears while the API writes

const port = 3100;
const openMeteoPort = 3199;
const alertsPort = 3198;
const apiPort = 3196;
/** The web server reads the API through this switchable proxy (e2e/api-proxy-fixture.mjs). */
const apiProxyPort = 3195;

/** The API-outage test: it runs in its own project once the others are done. */
const OUTAGE = /api-outage\.spec\.ts$/;

export default defineConfig({
  testDir: "e2e",
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? [["github"], ["html", { open: "never" }]] : "list",
  use: { baseURL: `http://localhost:${port}`, trace: "retain-on-failure" },
  projects: [
    { name: "phone", use: { ...devices["Pixel 7"] }, testIgnore: OUTAGE },
    { name: "desktop", use: { ...devices["Desktop Chrome"] }, testIgnore: OUTAGE },
    // Taking the shared API down would break tests running alongside it, so the outage test runs alone, after the rest.
    { name: "outage", use: { ...devices["Desktop Chrome"] }, testMatch: OUTAGE, dependencies: ["phone", "desktop"] },
  ],
  webServer: [
    // Tests run against the production build, so the service worker behaves as it will live.
    // Weather and alerts come from local stand-ins: no third-party calls in tests.
    { command: `PORT=${port} API_URL=http://127.0.0.1:${apiProxyPort} OPEN_METEO_URL=http://127.0.0.1:${openMeteoPort} ALERTS_URL=http://127.0.0.1:${alertsPort}/conditions/alerts.json pnpm start`, port, reuseExistingServer: false, // always ours, so it always gets the stand-in URLs
      timeout: 60_000 },
    // The trail API on a fresh in-memory database, filled from the repo's trails.json.
    { command: `pnpm --filter @trailaroo/api exec tsx src/main.ts`, env: { DATABASE_URL: "pglite://memory", PORT: String(apiPort), BETTER_AUTH_URL: `http://localhost:${port}`, EMAIL_OUTBOX_DIR: OUTBOX_DIR, EMAIL_LIMIT_PER_NETWORK: "10000", EMAIL_LIMIT_PER_ADDRESS: "1000", STAFF_EMAILS: STAFF.join(",") }, url: `http://127.0.0.1:${apiPort}/health`, reuseExistingServer: !process.env.CI, timeout: 120_000 },
    { command: "node e2e/api-proxy-fixture.mjs", url: `http://127.0.0.1:${apiProxyPort}/health`, reuseExistingServer: !process.env.CI, timeout: 10_000 },
    { command: "node e2e/open-meteo-fixture.mjs", url: `http://127.0.0.1:${openMeteoPort}/count`, reuseExistingServer: !process.env.CI, timeout: 10_000 },
    { command: "node e2e/alerts-fixture.mjs", url: `http://127.0.0.1:${alertsPort}/conditions/alerts.json`, reuseExistingServer: !process.env.CI, timeout: 10_000 },
  ],
});
