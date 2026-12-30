import { expect, test } from "@playwright/test";
import { FIXTURE_SLUG } from "./fixtures";

test("the service worker script is never kept by a CDN", async ({ request }) => {
  const res = await request.get("/serwist/sw.js?v=3");
  expect(res.ok()).toBe(true);
  expect(res.headers()["cache-control"]).toBe("no-cache, no-store, must-revalidate");
});

test("A visited trail page reopens in flight mode; an unvisited one shows the offline page", async ({ page, context }) => {
  await page.goto("/explore");
  await page.evaluate(() => navigator.serviceWorker.ready);
  // Only test offline once the service worker actually controls the page.
  await page.waitForFunction(() => !!navigator.serviceWorker.controller);
  const links = page.locator(".pcard .title-link");
  const visited = await links.nth(0).getAttribute("href");
  // Far down the list, so Next.js has not prefetched it while it was on screen.
  const unvisited = await links.last().getAttribute("href");

  await page.goto(visited ?? "/");
  const name = await page.getByRole("heading", { level: 1 }).textContent();

  await context.setOffline(true);
  await page.reload();
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(name ?? "");
  await expect(page.getByText("The map needs a connection.")).toBeVisible();

  // Navigate like a person following a link; Playwright's goto is sometimes cancelled while offline.
  await page.evaluate((href) => location.assign(href), unvisited ?? "/");
  // An offline navigation can report as aborted, so poll for the result rather than wait for the navigation.
  await expect(page).toHaveURL(new RegExp(`${unvisited}$`));
  await expect(page.getByRole("heading", { name: "You're offline" })).toBeVisible();
});

test("Saved opens in flight mode though it was never visited", async ({ page, context }) => {
  await page.goto("/explore");
  await page.evaluate(() => navigator.serviceWorker.ready);
  await page.waitForFunction(() => !!navigator.serviceWorker.controller);
  await context.setOffline(true);
  // Right after going offline Chrome sometimes cancels the navigation itself, so tap again until it lands.
  await expect(async () => {
    await page.evaluate(() => location.assign("/saved")).catch(() => {});
    await expect(page.getByRole("heading", { level: 1, name: "Saved" })).toBeVisible({ timeout: 2000 });
  }).toPass({ timeout: 15_000 });
});

// Chrome can fire "online" while still offline (navigator.onLine stays false), and a reload then cancels
// the link the person just tapped. A page they are reading or recording on must never reload by itself.
test("Coming back online never reloads a page in use", async ({ page }) => {
  await page.goto("/explore");
  await page.evaluate(() => navigator.serviceWorker.ready);
  const navigated = page.waitForEvent("framenavigated", { timeout: 1500 }).then(() => true, () => false);
  await page.evaluate(() => window.dispatchEvent(new Event("online")));
  expect(await navigated).toBe(false);
});

test("The offline page opened directly while online doesn't reload itself", async ({ page }) => {
  await page.goto("/~offline");
  // A mark on the window survives everything but a real reload (Next's own history updates also count as "navigated").
  await page.evaluate(() => Object.assign(window, { stayed: true }));
  await page.waitForTimeout(2000);
  expect(await page.evaluate(() => "stayed" in window)).toBe(true);
});

test("The offline page reloads into the real page once the connection is back", async ({ page, context }) => {
  await page.goto("/explore");
  await page.evaluate(() => navigator.serviceWorker.ready);
  await page.waitForFunction(() => !!navigator.serviceWorker.controller);
  const unvisited = await page.locator(".pcard .title-link").last().getAttribute("href");
  await context.setOffline(true);
  // Right after going offline Chrome sometimes cancels the navigation itself, so tap again until it lands.
  await expect(async () => {
    await page.evaluate((href) => location.assign(href), unvisited ?? "/").catch(() => {});
    await expect(page.getByRole("heading", { name: "You're offline" })).toBeVisible({ timeout: 2000 });
  }).toPass({ timeout: 15_000 });
  await context.setOffline(false);
  await expect(page.getByRole("heading", { level: 1 })).not.toHaveText("You're offline");
});

test("Search still finds places in flight mode once the place list has loaded", async ({ page, context }) => {
  await page.goto("/explore");
  await page.evaluate(() => navigator.serviceWorker.ready);
  await page.waitForFunction(() => !!navigator.serviceWorker.controller);
  const box = page.getByRole("searchbox", { name: "Trails across the ACT and NSW" });
  const placesLoaded = page.waitForResponse((r) => r.url().endsWith("/places.json") && r.ok());
  await box.click();
  await placesLoaded;
  // The service worker writes the response to its cache after handing it to the page: wait for the write.
  await page.waitForFunction(async () => Boolean(await caches.match("/places.json")));

  await context.setOffline(true);
  await page.reload();
  await box.fill("katoomba");
  await expect(page.getByRole("region", { name: "Search suggestions" }).getByRole("button", { name: /^Katoomba Town or suburb/ })).toBeVisible();
});

test("A trail's weather stays readable in flight mode once seen", async ({ page, context }) => {
  await page.goto("/explore");
  await page.evaluate(() => navigator.serviceWorker.ready);
  await page.waitForFunction(() => !!navigator.serviceWorker.controller);
  await page.goto(`/trails/${FIXTURE_SLUG}`);
  const heading = page.getByRole("heading", { name: "Weather at the trailhead", exact: true });
  const weather = page.getByRole("region", { name: "Weather at the trailhead", exact: true });
  await heading.scrollIntoViewIfNeeded();
  await expect(weather).toContainText("Rain in the last 72 hours");
  // The service worker writes the response to its cache after handing it to the page: wait for the write.
  await page.waitForFunction(async () => (await (await caches.open("weather")).keys()).length > 0);

  await context.setOffline(true);
  await page.reload();
  await heading.scrollIntoViewIfNeeded();
  await expect(weather).toContainText("Rain in the last 72 hours");
  await expect(weather).toContainText(/You're offline\. Last checked \d+ minutes? ago\./);
});
