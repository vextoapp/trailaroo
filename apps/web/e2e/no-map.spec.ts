// Screens whose map can't be drawn (no WebGL) or whose code didn't load (docs/mockups/record.html and trail.html).
import AxeBuilder from "@axe-core/playwright";
import { type BrowserContext, expect, type Page, test } from "@playwright/test";
import * as z from "zod/mini";
import { FIXTURE_SLUG } from "./fixtures";
import { startGps, walk } from "./gps";

type Position = [lon: number, lat: number];
const trailSchema = z.object({ lines: z.array(z.array(z.tuple([z.number(), z.number()]))) });

/** As in a browser with WebGL blocked or missing. */
const noWebGL = (page: Page) =>
  page.addInitScript(() => {
    const real = HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.getContext = function (this: HTMLCanvasElement, kind: string, ...rest: unknown[]) {
      return kind.startsWith("webgl") ? null : Reflect.apply(real, this, [kind, ...rest]);
    } as typeof real;
  });

/** The map's code answers 404, as a file that a new release took away, until `back()`. */
async function loseMapCode(context: BrowserContext, marker: string) {
  let lost = true;
  await context.route("**/_next/static/chunks/*.js", async (route) => {
    const res = await route.fetch();
    return lost && (await res.text()).includes(marker) ? route.fulfill({ status: 404 }) : route.fulfill({ response: res });
  });
  return { back: () => { lost = false; } };
}

const serious = async (page: Page) =>
  (await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"]).analyze()).violations.filter((v) => v.impact === "serious" || v.impact === "critical");

async function trailStart(page: Page): Promise<Position> {
  const res = await page.request.get(`/v1/trails/${FIXTURE_SLUG}`);
  const start = trailSchema.parse(await res.json()).lines[0]?.[0];
  if (!start) throw new Error("the trail has no line");
  return start;
}
const metres = async (page: Page) => Number.parseFloat((await page.locator(".stat", { hasText: "distance" }).locator(".value").innerText()).replace(/,/g, ""));
/** 60 m north from `from`, a fix a second. */
const walkNorth = (context: BrowserContext, page: Page, from: Position) => walk(context, page, [from, [from[0], from[1] + 60 / 111_195]], { speedMps: 3 });
const noFault = (page: Page) => expect(page.getByText("Something went wrong")).toHaveCount(0);

test.setTimeout(120_000);

test("a hike records in a browser that can't show maps", async ({ page, context }) => {
  const start = await trailStart(page);
  await noWebGL(page);
  await startGps(context, page, start);
  await page.goto("/record");
  await page.getByRole("button", { name: "Start recording" }).click();
  await expect(page.locator(".live-map").getByRole("status")).toHaveText("This browser can't show the map. Recording works without it.");
  await noFault(page);
  await walkNorth(context, page, start);
  await page.clock.runFor(6000);
  await expect.poll(() => metres(page)).toBeGreaterThanOrEqual(50);
  // Nothing that needs the map is offered; the way back in words still is.
  await expect(page.getByRole("button", { name: "Centre on me" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Compass bearing to a point" })).toHaveCount(0);
  await page.getByRole("button", { name: /^Back to start/ }).click();
  await expect(page.getByRole("button", { name: /^Back to start/ })).toContainText("in a straight line");
  await expect(page.getByText("On the map")).toHaveCount(0);
  expect(await serious(page)).toEqual([]);

  await page.getByRole("button", { name: "Finish" }).first().click();
  await page.getByRole("dialog").getByRole("button", { name: "Finish" }).click();
  await expect(page.locator(".summary-map").getByRole("status")).toHaveText("This browser can't show the map.");
  await noFault(page);
});

test("off the trail with no map, the alert doesn't mention one", async ({ page, context }) => {
  const res = await page.request.get(`/v1/trails/${FIXTURE_SLUG}`);
  const line = trailSchema.parse(await res.json()).lines[0] as Position[];
  await noWebGL(page);
  await startGps(context, page, line[0] as Position);
  await page.goto(`/record?trail=${FIXTURE_SLUG}`);
  await page.getByRole("button", { name: "Start recording" }).click();
  await walk(context, page, line.slice(0, 2), { speedMps: 3 });
  const from = line[1] as Position;
  await walk(context, page, [from, [from[0] + 0.004, from[1] + 0.004]], { speedMps: 5, skipFrames: true });
  const banner = page.locator(".notice", { has: page.getByRole("heading", { name: /^You're .+ off the trail$/ }) });
  await expect(banner).toContainText("from true north");
  await expect(banner).not.toContainText("map");
});

test("a live map whose code didn't load says so, recording carries on, and Try again brings it", async ({ page, context }) => {
  const start = await trailStart(page);
  const code = await loseMapCode(context, "track-casing");
  await startGps(context, page, start);
  await page.goto("/record");
  await page.getByRole("button", { name: "Start recording" }).click();
  await page.clock.runFor(3000);
  const status = page.locator(".live-map").getByRole("status");
  await expect(status).toHaveText("The map didn't load. Recording works without it.");
  await walkNorth(context, page, start);
  await page.clock.runFor(6000);
  await expect.poll(() => metres(page)).toBeGreaterThanOrEqual(50);
  await expect(page.getByRole("button", { name: "Centre on me" })).toHaveCount(0);
  expect(await serious(page)).toEqual([]);
  let loads = 0;
  page.on("load", () => loads++);
  code.back();
  await page.locator(".live-map").getByRole("button", { name: "Try again" }).click();
  await expect(page.locator(".live-map .map-canvas canvas")).toBeVisible();
  await expect(page.getByRole("button", { name: "Centre on me" })).toBeVisible();
  expect(loads).toBe(0); // never by reloading: that would leave a gap in the track
  await context.unrouteAll({ behavior: "ignoreErrors" });
});

test("the map's buttons wait for the map", async ({ page, context }) => {
  let send = () => {};
  const held = new Promise<void>((done) => { send = done; });
  await context.route("**/_next/static/chunks/*.js", async (route) => {
    const res = await route.fetch();
    if ((await res.text()).includes("track-casing")) await held;
    return route.fulfill({ response: res });
  });
  await startGps(context, page, await trailStart(page));
  await page.goto("/record");
  await page.getByRole("button", { name: "Start recording" }).click();
  await expect(page.getByRole("button", { name: "Pause" })).toBeVisible();
  await page.clock.runFor(1000);
  await expect(page.locator(".live-map .map-controls")).toHaveCount(0);
  send();
  await expect(page.locator(".live-map .map-controls")).toBeVisible();
  await context.unrouteAll({ behavior: "ignoreErrors" });
});

test("a trail page in a browser that can't show maps keeps everything else", async ({ page }) => {
  await noWebGL(page);
  await page.goto(`/trails/${FIXTURE_SLUG}`);
  await page.locator(".trail-map").scrollIntoViewIfNeeded();
  await expect(page.locator(".trail-map").getByRole("status")).toHaveText("This browser can't show the map. The route is described in words below.");
  await noFault(page);
  await expect(page.getByText("Route in words", { exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "3D flyover" })).toHaveCount(0);
  // No room is kept for the buttons that aren't there.
  const spare = await page.evaluate(() => (document.querySelector(".trail-map")?.getBoundingClientRect().bottom ?? 0) - (document.querySelector(".no-map")?.getBoundingClientRect().bottom ?? 0));
  expect(spare).toBeLessThan(1);
  expect(await serious(page)).toEqual([]);
});

test("Explore in a browser that can't show maps points to the list", async ({ page }) => {
  await noWebGL(page);
  await page.goto("/explore");
  const map = page.getByRole("button", { name: "Map", exact: true });
  if (await map.isVisible()) await map.click();
  await expect(page.locator(".ex-map").getByRole("status")).toHaveText("This browser can't show the map. Every trail is in the list.");
  await noFault(page);
});

test("a trail map whose code is gone for good reloads the page on Try again", async ({ page, context }) => {
  await page.clock.install();
  const code = await loseMapCode(context, '"map-modes"');
  await page.goto(`/trails/${FIXTURE_SLUG}`);
  const box = page.locator(".trail-map");
  await box.scrollIntoViewIfNeeded();
  await page.clock.runFor(3000);
  await expect(box.getByRole("status")).toHaveText("The map didn't load. The route is described in words below.");
  expect(await serious(page)).toEqual([]);
  // Still gone when asked for again, though the server answers: only a fresh page knows the new file's name.
  const checked = page.waitForRequest((r) => r.method() === "HEAD");
  const reloaded = page.waitForEvent("load");
  await box.getByRole("button", { name: "Try again" }).click();
  await page.clock.runFor(3000);
  await checked;
  code.back();
  await reloaded;
  await box.scrollIntoViewIfNeeded();
  await expect(box.locator(".map-canvas")).toBeVisible();
  await context.unrouteAll({ behavior: "ignoreErrors" });
});

test("Try again with no signal leaves the page up", async ({ page, context }) => {
  await page.clock.install();
  await loseMapCode(context, '"map-modes"');
  await page.goto(`/trails/${FIXTURE_SLUG}`);
  const box = page.locator(".trail-map");
  await box.scrollIntoViewIfNeeded();
  await page.clock.runFor(3000);
  await expect(box.getByRole("button", { name: "Try again" })).toBeVisible();
  let loads = 0;
  page.on("load", () => loads++);
  await context.setOffline(true);
  const refused = page.waitForEvent("requestfailed", (r) => r.method() === "HEAD");
  await box.getByRole("button", { name: "Try again" }).click();
  await expect(box.getByRole("status")).toHaveText("Loading map…");
  await page.clock.runFor(5000);
  await refused;
  await expect(box.getByRole("status")).toContainText("The map didn't load.");
  await expect(box.getByRole("button", { name: "Try again" })).toBeFocused();
  expect(loads).toBe(0);
  await context.unrouteAll({ behavior: "ignoreErrors" });
});

for (const [when, block] of [["while a hike is recording", false], ["while a hike is recording and storage is blocked", true]] as const) {
  test(`Try again ${when} never reloads the page`, async ({ page, context }) => {
    await loseMapCode(context, '"map-modes"');
    await startGps(context, page, await trailStart(page));
    if (block) await page.addInitScript(() => {
      const set = Storage.prototype.setItem;
      Storage.prototype.setItem = function (this: Storage, k: string, v: string) {
        if (k === "trailaroo.recording") throw new DOMException("blocked", "QuotaExceededError");
        set.call(this, k, v);
      };
    });
    await page.goto("/record");
    await page.getByRole("button", { name: "Start recording" }).click();
    await expect(page.getByRole("button", { name: "Pause" })).toBeVisible();
    let loads = 0;
    page.on("load", () => loads++);
    await page.getByRole("link", { name: "Explore" }).first().click();
    const box = page.locator(".trail-map");
    await page.locator(".pcard .title-link").first().click();
    await box.scrollIntoViewIfNeeded();
    await page.clock.runFor(3000);
    const answered = page.waitForResponse((r) => r.request().method() === "HEAD");
    await box.getByRole("button", { name: "Try again" }).click();
    await page.clock.runFor(3000);
    await answered;
    await page.clock.runFor(1000);
    await expect(box.getByRole("button", { name: "Try again" })).toBeVisible();
    expect(loads).toBe(0);
    await context.unrouteAll({ behavior: "ignoreErrors" });
  });
}

test("a map that came after all isn't lost to a reload", async ({ page, context }) => {
  await page.clock.install();
  const code = await loseMapCode(context, '"map-modes"');
  await page.goto(`/trails/${FIXTURE_SLUG}`);
  const box = page.locator(".trail-map");
  await box.scrollIntoViewIfNeeded();
  await page.clock.runFor(3000);
  let answer = () => {};
  const held = new Promise<void>((done) => { answer = done; });
  await context.route(`**/trails/${FIXTURE_SLUG}`, async (route) => {
    if (route.request().method() === "HEAD") await held;
    return route.continue();
  });
  const asked = page.waitForRequest((r) => r.method() === "HEAD");
  await box.getByRole("button", { name: "Try again" }).click();
  await page.clock.runFor(3000);
  await asked;
  code.back();
  await box.getByRole("button", { name: "Try again" }).click();
  await page.clock.runFor(3000);
  await expect(box.locator(".map-canvas")).toBeVisible();
  let loads = 0;
  page.on("load", () => loads++);
  const answered = page.waitForResponse((r) => r.request().method() === "HEAD");
  answer();
  await answered;
  await page.clock.runFor(1000);
  await expect(box.locator(".map-canvas")).toBeVisible();
  expect(loads).toBe(0);
  await context.unrouteAll({ behavior: "ignoreErrors" });
});

test("leaving before the server answers Try again reloads nothing", async ({ page, context }) => {
  await page.clock.install();
  await loseMapCode(context, '"map-modes"');
  await page.goto(`/trails/${FIXTURE_SLUG}`);
  const box = page.locator(".trail-map");
  await box.scrollIntoViewIfNeeded();
  await page.clock.runFor(3000);
  let answer = () => {};
  const held = new Promise<void>((done) => { answer = done; });
  await context.route(`**/trails/${FIXTURE_SLUG}`, async (route) => {
    if (route.request().method() === "HEAD") await held;
    return route.continue();
  });
  const asked = page.waitForRequest((r) => r.method() === "HEAD");
  await box.getByRole("button", { name: "Try again" }).click();
  await page.clock.runFor(3000);
  await asked;
  await page.getByRole("link", { name: "Saved" }).first().click();
  await expect(page).toHaveURL(/\/saved$/);
  let loads = 0;
  page.on("load", () => loads++);
  const answered = page.waitForResponse((r) => r.request().method() === "HEAD");
  answer();
  await answered;
  await page.clock.runFor(1000);
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
  expect(loads).toBe(0);
  await context.unrouteAll({ behavior: "ignoreErrors" });
});

for (const width of [320, 390]) {
  test(`at ${width} px nothing covers the 3D flyover button, and it never covers the map's keys`, async ({ page }) => {
    await page.setViewportSize({ width, height: 844 });
    await page.goto(`/trails/${FIXTURE_SLUG}`);
    await page.locator(".trail-map").scrollIntoViewIfNeeded();
    const button = page.getByRole("button", { name: "3D flyover" });
    await expect(button).toBeVisible({ timeout: 15_000 });
    await page.getByRole("radio", { name: "Steepness" }).check({ force: true });
    const boxes = await page.evaluate(() => {
      const box = (s: string) => document.querySelector(s)?.getBoundingClientRect();
      const map = box(".trail-map .map-canvas");
      const modes = box(".map-modes");
      return map && modes && { below: modes.top >= map.bottom, ratio: map.width / map.height };
    });
    expect(boxes?.below).toBe(true);
    expect(boxes?.ratio).toBeCloseTo(7 / 5, 1);
  });
}
