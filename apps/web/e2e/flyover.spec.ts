import { readFileSync } from "node:fs";
import AxeBuilder from "@axe-core/playwright";
import { expect, type Page, test } from "@playwright/test";
import { z } from "zod";
import { FIXTURE_SLUG } from "./fixtures";

// Map tiles from tiles.trailaroo.com fail from localhost (the bucket only allows our domains): the flyover must still
// work, flat. The service worker is blocked so requests are seen as they happen.
test.use({ serviceWorkers: "block" });

const fixtureUrl = `/trails/${FIXTURE_SLUG}`;
const trailMap = (page: Page) => page.locator(".trail-map .map-canvas");
const flyButton = (page: Page) => page.getByRole("button", { name: "3D flyover", exact: true });
const status = (page: Page) => page.locator(".trail-map").getByRole("status");
const bar = (page: Page) => page.locator(".fly-bar");
const tourButton = (page: Page) => page.getByRole("button", { name: "Photo tour", exact: true });
const card = (page: Page) => page.getByRole("region", { name: "Photo tour", exact: true });
/** The readout's distance done, in metres ("350 m of 1.7 km" -> 350, "1.2 km of …" -> 1200). */
async function doneM(page: Page): Promise<number> {
  const text = (await bar(page).locator(".readout").textContent()) ?? "";
  const m = text.match(/^([\d.,]+)\s*(k?m) of/);
  if (!m) throw new Error(`readout: ${text}`);
  return Number((m[1] ?? "").replace(/,/g, "")) * (m[2] === "km" ? 1000 : 1);
}

// CI renders 3D terrain in software, about 1 s per step: give every test triple time.
test.beforeEach(() => test.slow());

/**
 * A trail of 15 km or more flies for the full 90 s. The fixture's 1.7 km takes only 20 s, which a slow CI runner can
 * use up before the test acts: Pause then turns into Play as the click lands, and the click starts it again.
 */
const longUrl = () => {
  const long = trails.find((t) => t.lengthM >= 15_000);
  if (!long) throw new Error("no trail of 15 km or more");
  return `/trails/${long.slug}`;
};

async function startFlyover(page: Page, url = longUrl()) {
  await page.goto(url);
  await flyButton(page).click();
  await expect(trailMap(page)).toHaveAttribute("data-tour", "playing");
}

test("flyover plays and stops", async ({ page }) => {
  await startFlyover(page);
  await expect(status(page)).toHaveText("Flyover playing.");
  for (const name of ["Pause", "Stop"]) await expect(bar(page).getByRole("button", { name, exact: true })).toBeVisible();
  await expect(bar(page).getByRole("link", { name: "Route in words", exact: true })).toBeVisible();
  await expect(bar(page)).toContainText(/ of /);
  await bar(page).getByRole("button", { name: "Pause", exact: true }).click();
  await expect(trailMap(page)).toHaveAttribute("data-tour", "paused");
  await expect(status(page)).toHaveText("Flyover paused.");
  await bar(page).getByRole("button", { name: "Stop", exact: true }).click();
  await expect(trailMap(page)).toHaveAttribute("data-tour", "off");
  await expect(bar(page)).toHaveCount(0);
  await expect(flyButton(page)).toBeFocused();
});

test("Escape stops the flyover and returns focus", async ({ page }) => {
  await startFlyover(page);
  await page.keyboard.press("Escape");
  await expect(trailMap(page)).toHaveAttribute("data-tour", "off");
  await expect(flyButton(page)).toBeFocused();
});

test("dragging the map pauses the flyover", async ({ page }) => {
  await startFlyover(page);
  await expect.poll(() => doneM(page)).toBeGreaterThan(0); // some way along, so a restart from 0 would show
  await trailMap(page).scrollIntoViewIfNeeded();
  const box = await trailMap(page).boundingBox();
  if (!box) throw new Error("no map");
  const x = box.x + box.width / 2;
  const y = box.y + box.height / 4; // clear of the bar, which covers the foot of the map from 480 px
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + 60, y + 30, { steps: 2 });
  await page.mouse.up();
  await expect(trailMap(page)).toHaveAttribute("data-tour", "paused");
  const paused = await doneM(page);
  expect(paused).toBeGreaterThan(0);
  // Play publishes the distance at once (then every 250 ms): read it straight away, before the loop can catch up.
  await bar(page).getByRole("button", { name: "Play", exact: true }).click();
  await expect(trailMap(page)).toHaveAttribute("data-tour", "playing");
  expect(await doneM(page)).toBeGreaterThanOrEqual(paused);
});

test("Tab on the map doesn't pause the flyover; an arrow key does", async ({ page }) => {
  await startFlyover(page);
  const canvas = page.locator(".trail-map canvas");
  await canvas.focus();
  await page.keyboard.press("Tab");
  await page.waitForTimeout(300);
  await expect(trailMap(page)).toHaveAttribute("data-tour", "playing");
  await canvas.focus();
  await page.keyboard.press("ArrowRight");
  await expect(trailMap(page)).toHaveAttribute("data-tour", "paused");
});

test("going offline mid-flyover puts focus on the map", async ({ page, context }) => {
  await startFlyover(page);
  await expect(bar(page).getByRole("button", { name: "Pause", exact: true })).toBeFocused();
  await context.setOffline(true);
  await expect(bar(page)).toHaveCount(0);
  await expect(trailMap(page)).toBeFocused();
  await context.setOffline(false);
});

test("the flyover button hides while offline", async ({ page, context }) => {
  await page.goto(fixtureUrl);
  await expect(flyButton(page)).toBeVisible(); // the map has loaded
  await context.setOffline(true);
  await expect(flyButton(page)).toHaveCount(0);
  await context.setOffline(false);
  await expect(flyButton(page)).toBeVisible();
});

test("the map loads, flat, when the tile server fails after a delay", async ({ page }) => {
  // A failure that lands after the map has gone idle; on a slow CI runner the usual instant failure can too.
  await page.route("https://tiles.trailaroo.com/**", async (route) => {
    await new Promise((r) => setTimeout(r, 3000));
    await route.abort();
  });
  await page.goto(fixtureUrl);
  await expect(flyButton(page)).toBeVisible({ timeout: 15_000 });
});

test("a theme change stops the flyover", async ({ page }) => {
  await startFlyover(page);
  await page.getByRole("button", { name: /^Switch to (light|dark) theme$/ }).click();
  await expect(trailMap(page)).toHaveAttribute("data-tour", "off");
  await expect(bar(page)).toHaveCount(0);
});

test("the flyover starts again after a theme change stops it", async ({ page }) => {
  await startFlyover(page);
  await page.getByRole("button", { name: /^Switch to (light|dark) theme$/ }).click();
  await expect(trailMap(page)).toHaveAttribute("data-tour", "off");
  await flyButton(page).click();
  await expect(trailMap(page)).toHaveAttribute("data-tour", "playing");
});

test("reduced motion shows a still 3D view", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto(fixtureUrl);
  await flyButton(page).click();
  await expect(trailMap(page)).toHaveAttribute("data-tour", "still");
  await expect(bar(page)).toContainText("Reduced motion is on, so this is a still 3D view of the route.");
  await expect(bar(page).getByRole("button", { name: "Pause", exact: true })).toHaveCount(0);
  await expect(bar(page).getByRole("button", { name: "Stop", exact: true })).toBeVisible();
  await expect(bar(page).getByRole("link", { name: "Route in words", exact: true })).toBeVisible();
  await expect(trailMap(page)).toHaveAttribute("data-center", /,/);
  const center = await trailMap(page).getAttribute("data-center");
  await page.waitForTimeout(1000);
  await expect(trailMap(page)).toHaveAttribute("data-center", center ?? "");
});

test("Route in words opens the text version", async ({ page }) => {
  await startFlyover(page);
  await bar(page).getByRole("link", { name: "Route in words", exact: true }).click();
  const details = page.locator("details#route-words");
  await expect(details).toHaveAttribute("open", "");
  await expect(details.locator("summary")).toBeFocused();
  await expect(trailMap(page)).toHaveAttribute("data-tour", "paused");
});

test("the flyover code loads only on tap", async ({ page }) => {
  const scripts: string[] = [];
  page.on("request", (r) => { if (r.resourceType() === "script" && r.url().startsWith("http")) scripts.push(r.url()); });
  await page.goto(fixtureUrl);
  await expect(flyButton(page)).toBeVisible();
  await page.waitForLoadState("networkidle");
  const before = [...scripts];
  // The flyover chunk registers its export by name ("startFlyover" in quotes); the map chunk only reads it after the import.
  for (const url of before) expect(await (await page.request.get(url)).text(), url).not.toContain('"startFlyover"');
  await flyButton(page).click();
  await expect(trailMap(page)).toHaveAttribute("data-tour", "playing");
  expect(scripts.length).toBeGreaterThan(before.length);
});

test("the flyover bar has no serious accessibility violations", async ({ page }) => {
  await startFlyover(page);
  await bar(page).getByRole("button", { name: "Pause", exact: true }).click();
  const violations = (await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"]).analyze()).violations.filter(
    (v) => v.impact === "serious" || v.impact === "critical",
  );
  expect(violations).toEqual([]);
});

// Photo tour. Core's data modules import JSON without import attributes, which Playwright's ESM loader rejects, so
// read the files directly (as trail.spec.ts does). Only the fields these tests use.
const readJson = (path: string): unknown => JSON.parse(readFileSync(new URL(path, import.meta.url), "utf8"));
const position = z.tuple([z.number(), z.number()]);
const trails = z
  .object({ trails: z.array(z.object({ slug: z.string(), osmId: z.number(), lengthM: z.number(), lines: z.array(z.array(position)) })) })
  .parse(readJson("../../../packages/core/data/trails.json")).trails;
const photos = z
  .record(z.string(), z.array(z.object({ title: z.string(), author: z.string(), sourceUrl: z.string(), at: position })))
  .parse(readJson("../../../packages/core/data/trail-photos.json"));
const withPhotos = trails.find((t) => (photos[String(t.osmId)]?.length ?? 0) >= 2);
/**
 * The trail's photos in route order, as the page orders them (core's tourOrder): by distance along the route to the
 * nearest point on it (core's nearestOnLines, whole metres), input order breaking ties. Replicated because core's
 * client barrel imports JSON, which this loader rejects.
 */
const alongRoute = (trail: (typeof trails)[number]) => {
  const atM = ([x, y]: [number, number]) => {
    const ky = (Math.PI / 180) * 6_371_008.8;
    const kx = ky * Math.cos((y * Math.PI) / 180);
    let best = Infinity, bestAt = 0, along = 0;
    for (const line of trail.lines) {
      for (let i = 1; i < line.length; i++) {
        const [a0, a1] = line[i - 1] as [number, number], [b0, b1] = line[i] as [number, number];
        const ax = (a0 - x) * kx, ay = (a1 - y) * ky, dx = (b0 - a0) * kx, dy = (b1 - a1) * ky;
        const len2 = dx * dx + dy * dy;
        const t = len2 ? Math.max(0, Math.min(1, -(ax * dx + ay * dy) / len2)) : 0;
        const d = Math.hypot(ax + t * dx, ay + t * dy);
        if (d < best) { best = d; bestAt = along + t * Math.sqrt(len2); }
        along += Math.sqrt(len2);
      }
    }
    return Math.round(bestAt);
  };
  return [...(photos[String(trail.osmId)] ?? [])].map((p, i) => ({ p, i, m: atM(p.at) })).sort((a, b) => a.m - b.m || a.i - b.i).map((x) => x.p);
};

async function startTour(page: Page) {
  test.skip(!withPhotos, "No trail has 2 or more picked photos yet (pnpm data:photos); the photo tour only shows with 2+.");
  await page.goto(`/trails/${withPhotos?.slug}`);
  await tourButton(page).click();
  await expect(trailMap(page)).toHaveAttribute("data-tour", "tour");
}

test("no photo tour on a trail without photos", async ({ page }) => {
  await page.goto(fixtureUrl);
  await expect(flyButton(page)).toBeVisible(); // the map has loaded
  await expect(tourButton(page)).toHaveCount(0);
});

test("the photo tour steps through the photos along the route", async ({ page }) => {
  await startTour(page);
  const ordered = withPhotos ? alongRoute(withPhotos) : [];
  const [first, second] = ordered;
  if (!first || !second) throw new Error("needs 2 photos");
  const n = ordered.length;
  // The photo is decorative (alt=""): the heading next to it carries the title.
  await expect(card(page).locator("img")).toBeVisible();
  await expect(card(page).locator("img")).toHaveAttribute("alt", "");
  await expect(card(page).getByRole("heading", { name: first.title, exact: true })).toBeVisible();
  await expect(card(page).getByRole("link", { name: first.author, exact: true })).toHaveAttribute("href", first.sourceUrl);
  await expect(card(page)).toContainText(`Photo 1 of ${n}`);
  await expect(status(page)).toHaveText(`Photo 1 of ${n}: ${first.title}.`);
  await expect(card(page).getByRole("button", { name: "Previous photo", exact: true })).toBeDisabled();
  await card(page).getByRole("button", { name: "Next photo", exact: true }).click();
  await expect(card(page)).toContainText(`Photo 2 of ${n}`);
  await expect(card(page).getByRole("heading", { name: second.title, exact: true })).toBeVisible();
  await expect(status(page)).toHaveText(`Photo 2 of ${n}: ${second.title}.`);
  await expect(card(page).getByRole("button", { name: "Previous photo", exact: true })).toBeEnabled();
  await card(page).getByRole("button", { name: "Close photo tour", exact: true }).click();
  await expect(trailMap(page)).toHaveAttribute("data-tour", "off");
  await expect(card(page)).toHaveCount(0);
  await expect(tourButton(page)).toBeFocused();
});

test("Escape closes the photo tour and returns focus", async ({ page }) => {
  await startTour(page);
  await page.keyboard.press("Escape");
  await expect(trailMap(page)).toHaveAttribute("data-tour", "off");
  await expect(tourButton(page)).toBeFocused();
});

test("the photo tour card has no serious accessibility violations", async ({ page }) => {
  await startTour(page);
  const violations = (await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"]).analyze()).violations.filter(
    (v) => v.impact === "serious" || v.impact === "critical",
  );
  expect(violations).toEqual([]);
});
