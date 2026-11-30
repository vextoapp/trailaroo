import { defineConfig, devices } from "@playwright/test";

const port = 3100;
const openMeteoPort = 3199;
const alertsPort = 3198;

export default defineConfig({
  testDir: "e2e",
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? [["github"], ["html", { open: "never" }]] : "list",
  use: { baseURL: `http://localhost:${port}`, trace: "retain-on-failure" },
  projects: [
    { name: "phone", use: { ...devices["Pixel 7"] } },
    { name: "desktop", use: { ...devices["Desktop Chrome"] } },
  ],
  webServer: [
    // Tests run against the production build, so the service worker behaves as it will live.
    // Weather and alerts come from local stand-ins: no third-party calls in tests.
    { command: `PORT=${port} OPEN_METEO_URL=http://127.0.0.1:${openMeteoPort} ALERTS_URL=http://127.0.0.1:${alertsPort}/conditions/alerts.json pnpm start`, port, reuseExistingServer: false, // always ours, so it always gets the stand-in URLs
      timeout: 60_000 },
    { command: "node e2e/open-meteo-fixture.mjs", url: `http://127.0.0.1:${openMeteoPort}/count`, reuseExistingServer: !process.env.CI, timeout: 10_000 },
    { command: "node e2e/alerts-fixture.mjs", url: `http://127.0.0.1:${alertsPort}/conditions/alerts.json`, reuseExistingServer: !process.env.CI, timeout: 10_000 },
  ],
});
