import { expect, test } from "@playwright/test";
import { FIXTURE_SLUG } from "./fixtures";

// Pages are built from the API and revalidated every 5 minutes; while the API is down they keep serving their last good copy.
const proxy = "http://127.0.0.1:3195";
// Runs alone in the "outage" project (playwright.config.ts), after every other test, so nothing else sees the API down.
test.describe.configure({ mode: "serial" });
test.afterEach(async ({ request }) => {
  await request.post(`${proxy}/__up`);
});

test("Explore and trail pages still load while the API is down", async ({ page, request }) => {
  await request.post(`${proxy}/__down`);
  expect((await request.get(`${proxy}/v1/trails`)).status()).toBe(503);
  const explore = await page.goto("/explore");
  expect(explore?.status()).toBe(200);
  await expect(page.locator(".pcard, article").first()).toBeVisible();
  const trail = await page.goto(`/trails/${FIXTURE_SLUG}`);
  expect(trail?.status()).toBe(200);
  await expect(page.getByRole("heading", { level: 1 })).toContainText("Hermitage");
});
