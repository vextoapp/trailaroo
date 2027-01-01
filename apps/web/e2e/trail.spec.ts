import { readFileSync } from "node:fs";
import AxeBuilder from "@axe-core/playwright";
import { expect, type Page, test } from "@playwright/test";
import { z } from "zod";
import { FIXTURE_SLUG } from "./fixtures";

// Core's data modules import JSON without import attributes, which Playwright's ESM loader rejects, so read the files directly.
const readJson = (path: string): unknown => JSON.parse(readFileSync(new URL(path, import.meta.url), "utf8"));
// Only the fields these tests use.
const trailsSchema = z.object({
  trails: z.array(z.object({
    slug: z.string(),
    osmId: z.number(),
    sights: z.array(z.object({ osm: z.string() })).optional(),
    tags: z.array(z.unknown()).optional(),
    stats: z.unknown().optional(),
    pois: z.array(z.object({ kind: z.string(), osm: z.string() })).optional(),
    surface: z.array(z.unknown()).optional(),
  })),
});
const trails = trailsSchema.parse(readJson("../../../packages/core/data/trails.json")).trails;
const photos = z.record(z.string(), z.array(z.unknown())).parse(readJson("../../../packages/core/data/trail-photos.json"));

const fixtureUrl = `/trails/${FIXTURE_SLUG}`;
const fixture = trails.find((t) => t.slug === FIXTURE_SLUG);
const section = (page: Page, name: string) => page.getByRole("region", { name, exact: true });

const seriousViolations = async (page: Page) =>
  (await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"]).analyze()).violations.filter(
    (v) => v.impact === "serious" || v.impact === "critical",
  );

test("description is written from map data", async ({ page }) => {
  await page.goto(fixtureUrl);
  const about = section(page, "About this trail");
  await expect(about).toContainText("A one-way walk of 1.7 km in Sydney Harbour National Park, climbing 15 m. Mostly dirt. It passes Steele Point Cottage, Mount Trefle and George. The nearest town is Vaucluse, 1.1 km away.");
  await expect(about).toContainText("Written from map data");
});

test("getting there", async ({ page }) => {
  await page.goto(fixtureUrl);
  const about = section(page, "About this trail");
  for (const [name, mode] of [["Drive", "driving"], ["Public transport", "transit"], ["Walk", "walking"]] as const) {
    const href = await about.getByRole("link", { name: `${name} (opens in a new tab)`, exact: true }).getAttribute("href");
    expect(href).toContain(`travelmode=${mode}`);
    expect(href).toContain("destination=-33.851719,151.265173");
  }
});

test("top sights with sources", async ({ page }) => {
  await page.goto(fixtureUrl);
  const sights = section(page, "Top sights");
  const cottage = sights.getByRole("article").filter({ hasText: "Steele Point Cottage" });
  await expect(cottage).toContainText(/ at \d+(\.\d)? k?m/);
  await expect(cottage.getByRole("link", { name: "Steele Point Cottage" })).toHaveAttribute("href", "https://www.openstreetmap.org/way/680634450");
  const battery = sights.getByRole("article").filter({ hasText: "Steel Point Battery" });
  await expect(battery).toContainText("Fort on the shores of Sydney Harbour, Australia");
  await expect(battery).toContainText("Description from Wikidata, CC0");
  await expect(battery.getByRole("link", { name: "Wikidata" })).toHaveAttribute("href", "https://www.wikidata.org/wiki/Q7605697");
});

test("tags say where they came from", async ({ page }) => {
  await page.goto(fixtureUrl);
  const tags = section(page, "What it's like");
  await expect(tags.getByRole("listitem").filter({ hasText: "No dogs" })).toContainText("Tagged on the route in OpenStreetMap");
  await expect(tags).toContainText("Kid-friendly and wheelchair access aren't tagged for this trail, so we don't say either way.");
});

test("exports and edit link", async ({ page }) => {
  await page.goto(fixtureUrl);
  await expect(page.getByRole("link", { name: "Export GPX", exact: true })).toHaveAttribute("href", `${fixtureUrl}/route.gpx`);
  await expect(page.getByRole("link", { name: "Export KML", exact: true })).toHaveAttribute("href", `${fixtureUrl}/route.kml`);
  await expect(page.getByRole("link", { name: "Suggest an edit on OpenStreetMap", exact: true })).toHaveAttribute("href", /openstreetmap\.org\/edit\?relation=1459181$/);
  await expect(page.getByRole("link", { name: "Suggest an edit", exact: true }).first()).toHaveAttribute("href", "#suggest-edit");
});

test("share copies the link when Web Share is missing", async ({ page, context }) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await page.addInitScript(() => {
    // biome-ignore lint/suspicious/noExplicitAny: removing a built-in for the test
    delete (Navigator.prototype as any).share;
  });
  await page.goto(fixtureUrl);
  // The button only works once React has hydrated, so retry the click until the confirmation shows.
  await expect(async () => {
    await page.getByRole("button", { name: "Share", exact: true }).click();
    await expect(page.getByText("Link copied")).toBeVisible({ timeout: 1000 });
  }).toPass({ timeout: 10_000 });
  expect(await page.evaluate(() => navigator.clipboard.readText())).toContain(`/trails/${FIXTURE_SLUG}`);
});

test("share says so when the link can't be copied", async ({ page }) => {
  await page.addInitScript(() => {
    // biome-ignore lint/suspicious/noExplicitAny: removing a built-in for the test
    delete (Navigator.prototype as any).share;
    navigator.clipboard.writeText = () => Promise.reject(new Error("denied"));
  });
  await page.goto(fixtureUrl);
  await expect(async () => {
    await page.getByRole("button", { name: "Share", exact: true }).click();
    await expect(page.getByText("Couldn't copy the link.")).toBeVisible({ timeout: 1000 });
  }).toPass({ timeout: 10_000 });
});

test("nearby and similar", async ({ page }) => {
  await page.goto(fixtureUrl);
  await expect(section(page, "Nearby trails")).toBeVisible();
  for (const name of ["Nearby trails", "Similar trails"]) {
    const s = section(page, name);
    if (!(await s.count())) continue;
    const cards = s.locator(".pcard");
    const n = await cards.count();
    expect(n).toBeGreaterThanOrEqual(1);
    expect(n).toBeLessThanOrEqual(4);
    for (const href of await s.getByRole("link").evaluateAll((as) => as.map((a) => a.getAttribute("href")))) {
      expect(href).not.toBe(fixtureUrl);
    }
  }
});

test("a trail with little data still renders", async ({ page }) => {
  // Every imported trail has elevation stats, so take one without sights or tags (and without stats if one ever appears).
  const sparse = trails.filter((t) => !t.sights && !t.tags).sort((a, b) => Number(!!a.stats) - Number(!!b.stats))[0];
  expect(sparse).toBeDefined();
  await page.goto(`/trails/${sparse?.slug}`);
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
  await expect(page.locator("main")).not.toContainText("undefined");
  await expect(section(page, "Top sights")).toHaveCount(0);
  // No tags is "we don't know", so the section stays with just the untagged note.
  await expect(section(page, "What it's like")).toContainText("Dogs, kid-friendly and wheelchair access aren't tagged for this trail, so we don't say either way.");
  await expect(section(page, "What it's like").getByRole("listitem")).toHaveCount(0);
  if (!sparse?.stats) await expect(page.locator(".trail-stats")).toHaveCount(0);
});

test("photo carousel", async ({ page }) => {
  const withPhotos = trails.find((t) => (photos[String(t.osmId)]?.length ?? 0) >= 2);
  test.skip(!withPhotos, "No trail has 2 or more picked photos yet (pnpm data:photos); the carousel only shows with 2+.");
  await page.goto(`/trails/${withPhotos?.slug}`);
  const carousel = page.getByRole("region", { name: /^Photos of / });
  const count = carousel.locator(".photo-count");
  await expect(carousel.getByRole("group", { name: "Swipe or use the buttons to see more photos" })).toBeVisible();
  await expect(count).toHaveText(/^1 of \d+$/);
  const previous = carousel.getByRole("button", { name: /^Previous photo of / });
  await expect(previous).toHaveAttribute("aria-disabled", "true");
  const credit = await carousel.locator(".credit").textContent();
  await expect(async () => {
    await carousel.getByRole("button", { name: /^Next photo of / }).click();
    await expect(count).toHaveText(/^2 of \d+$/, { timeout: 1000 });
  }).toPass({ timeout: 10_000 });
  await expect(carousel.locator(".credit")).not.toHaveText(credit ?? "");
  await expect(previous).toHaveAttribute("aria-disabled", "false");
  // At the end, Next stays focused but does nothing.
  const next = carousel.getByRole("button", { name: /^Next photo of / });
  const total = Number((await count.textContent())?.match(/of (\d+)/)?.[1]);
  for (let n = 3; n <= total; n++) {
    await next.click();
    await expect(count).toHaveText(`${n} of ${total}`);
  }
  await expect(next).toHaveAttribute("aria-disabled", "true");
  await next.focus();
  await next.press("Enter");
  await expect(next).toBeFocused();
  await expect(count).toHaveText(`${total} of ${total}`);
});

const trailMap = (page: Page) => page.locator(".trail-map .map-canvas");

test("map modes", async ({ page }) => {
  await page.goto(fixtureUrl);
  const modes = page.getByRole("radiogroup", { name: "Colour the route by" });
  for (const name of ["Plain", "Steepness", "Surface"]) await expect(modes.getByRole("radio", { name, exact: true })).toBeVisible();
  await expect(modes.getByRole("radio", { name: "Plain", exact: true })).toBeChecked();
  await expect(trailMap(page)).toHaveAttribute("data-colour", "plain");
  await modes.getByRole("radio", { name: "Surface", exact: true }).check();
  await expect(trailMap(page)).toHaveAttribute("data-colour", "surface");
  const legend = page.locator(".trail-map .map-legend");
  for (const name of ["Sealed", "Gravel", "Dirt", "Unknown"]) await expect(legend).toContainText(name);
  // Not stored: a fresh visit starts plain again.
  await page.reload();
  await expect(page.getByRole("radiogroup", { name: "Colour the route by" }).getByRole("radio", { name: "Plain", exact: true })).toBeChecked();
  await expect(trailMap(page)).toHaveAttribute("data-colour", "plain");
});

test("map extras", async ({ page }) => {
  await page.goto(fixtureUrl);
  await expect(trailMap(page)).toHaveAttribute("data-poi-count", String(fixture?.pois?.length ?? 0));
  await expect(trailMap(page)).toHaveAttribute("data-arrows", "on");
});

test("route in words", async ({ page }) => {
  await page.goto(fixtureUrl);
  const words = page.locator("details", { has: page.getByText("Route in words", { exact: true }) });
  await words.getByText("Route in words", { exact: true }).click();
  const items = words.getByRole("listitem");
  await expect(items.first()).toHaveText(/^Start:/);
  const kindNames: Record<string, string> = { water: "Drinking water", toilets: "Toilets", parking: "Parking", shelter: "Shelter", viewpoint: "Viewpoint" };
  const sightIds = new Set((fixture?.sights ?? []).map((s) => s.osm));
  const kinds = new Set((fixture?.pois ?? []).filter((p) => !sightIds.has(p.osm)).map((p) => p.kind));
  expect(kinds.size).toBeGreaterThan(0);
  for (const kind of kinds) await expect(items.filter({ hasText: kindNames[kind] ?? kind }).first()).toBeVisible();
  await expect(trailMap(page)).toHaveAttribute("aria-label", /Route in words/);
});

test("steepness profile", async ({ page }) => {
  await page.goto(fixtureUrl);
  const profile = page.locator(".elevation");
  await expect(profile).toContainText(/Max grade \d+%/);
  const legend = page.locator(".band-legend");
  for (const band of ["Flat, under 5%", "Moderate, 5 to under 10%", "Steep, 10 to under 15%", "Very steep, 15% or more"]) await expect(legend).toContainText(band);
  await expect(profile.locator("th").filter({ hasText: /^Grade$/ })).toHaveCount(1);
});

test("surface breakdown", async ({ page }) => {
  await page.goto(fixtureUrl);
  const surface = section(page, "Surface");
  let total = 0;
  for (const name of ["Sealed", "Gravel", "Dirt", "Unknown"]) {
    const text = (await surface.getByRole("listitem").filter({ hasText: name }).textContent()) ?? "";
    expect(text).toMatch(/\d+(\.\d)? k?m, \d+%/);
    total += Number(text.match(/(\d+)%/)?.[1]);
  }
  expect(Math.abs(total - 100)).toBeLessThanOrEqual(1);
  await expect(surface).toContainText('From the surface tag on each OpenStreetMap path. "Unknown" means it isn\'t tagged.');
});

test("surface breakdown is hidden without surface data", async ({ page }) => {
  const bare = trails.find((t) => !t.surface);
  test.skip(!bare, "Every imported trail has surface runs today.");
  await page.goto(`/trails/${bare?.slug}`);
  await expect(section(page, "Surface")).toHaveCount(0);
});

test("the trail page has no serious accessibility violations", async ({ page }) => {
  await page.goto(fixtureUrl);
  expect(await seriousViolations(page)).toEqual([]);
});

const weather = (page: Page) => section(page, "Weather at the trailhead");
/** The panel loads when it nears the viewport, so scroll to its heading. */
const scrollToWeather = (page: Page) => page.getByRole("heading", { name: "Weather at the trailhead", exact: true }).scrollIntoViewIfNeeded();

test("weather loads when scrolled to", async ({ page }) => {
  const asked: string[] = [];
  page.on("request", (r) => {
    if (new URL(r.url()).pathname.startsWith("/weather/")) asked.push(r.url());
  });
  await page.goto(fixtureUrl);
  await page.waitForLoadState("load");
  await page.waitForTimeout(500);
  expect(asked).toEqual([]);

  const answer = page.waitForResponse((r) => new URL(r.url()).pathname.startsWith("/weather/"));
  await scrollToWeather(page);
  const w = weather(page);
  // The server keeps a forecast for an hour. One it fetched before midnight in Canberra starts with a day that's over, which isn't shown.
  const { fetchedAt } = z.object({ fetchedAt: z.number() }).parse(await (await answer).json());
  const day = (ms: number) => new Intl.DateTimeFormat("en-CA", { timeZone: "Australia/Sydney" }).format(ms);
  const days = day(fetchedAt * 1000) < day(Date.now()) ? 6 : 7;
  await expect(w.getByRole("list", { name: "Forecast for the next 7 days" }).getByRole("listitem")).toHaveCount(days);
  for (const text of [/^UV \d+, [a-z ]+$/, /^Wind \d+ km\/h (N|NE|E|SE|S|SW|W|NW)$/, /^Rain chance \d+%$/, /^Rain in the last 72 hours: \d+(\.\d)? mm$/, /^Sunrise \d+:\d\d am, sunset \d+:\d\d pm$/]) {
    await expect(w.getByText(text)).toBeVisible();
  }
  await expect(w).toContainText(/Open-Meteo, CC BY 4\.0, updated \d+:\d\d [ap]m/);
  await w.getByText("Hour by hour", { exact: true }).click();
  await expect(w.getByRole("table", { name: "Weather hour by hour for the next 24 hours" })).toBeVisible();
  const hours = w.getByRole("region", { name: "Weather hour by hour for the next 24 hours" });
  await hours.focus();
  await expect(hours).toBeFocused();
  expect(asked).toHaveLength(1);
});

test("computed conditions say why", async ({ page }) => {
  await page.goto(fixtureUrl);
  await scrollToWeather(page);
  const wet = weather(page).getByRole("note").filter({ hasText: "Likely wet underfoot." });
  await expect(wet).toContainText("Computed");
  await expect(wet).toContainText(/Because \d+(\.\d)? mm of rain fell in the last 72 hours\. Open-Meteo, \d+:\d\d [ap]m/);
});

test("a page left open stops computing conditions once the forecast is 6 hours old", async ({ page }) => {
  await page.clock.install();
  await page.goto(fixtureUrl);
  await scrollToWeather(page);
  const w = weather(page);
  await expect(w.getByRole("note").filter({ hasText: "Likely wet underfoot." })).toBeVisible();
  // Time passes with the page open and no new fetch; the panel re-cuts the same forecast every minute.
  await page.clock.fastForward("06:10:00");
  await expect(w.getByRole("status").filter({ hasText: /This forecast is from .+\. Conditions aren't worked out from an old forecast\./ })).toBeVisible();
  await expect(w.getByText("Likely wet underfoot.")).toHaveCount(0);
  await expect(w.getByText(/^Rain in the last 72 hours as of .+: \d+(\.\d)? mm$/)).toBeVisible();
});

test.describe(() => {
  // page.route can't see requests the service worker answers, so the simulated failure only works without it.
  test.use({ serviceWorkers: "block" });
  test("weather failure", async ({ page }) => {
    await page.route("**/weather/**", (r) => r.fulfill({ status: 502, contentType: "application/json", body: '{"error":"unavailable"}' }));
    await page.goto(fixtureUrl);
    await scrollToWeather(page);
    await expect(weather(page)).toContainText("Weather isn't available right now.");
    await expect(weather(page).getByRole("button", { name: "Try again" })).toBeVisible();
    await expect(weather(page)).not.toContainText("Rain in the last 72 hours");
    await expect(section(page, "About this trail")).toContainText("A one-way walk of 1.7 km");
    await expect(section(page, "Nearby trails")).toBeVisible();
    await expect(section(page, "About this data")).toBeVisible();
  });

  test("coming back online refreshes a stale forecast at once", async ({ page, context }) => {
    let served = 0;
    await page.route("**/weather/**", async (r) => {
      served++;
      const body: unknown = await (await r.fetch()).json();
      // The first answer is a two-hour-old copy, as the service worker would hand over offline.
      const aged = served === 1 ? { ...(body as Record<string, unknown>), fetchedAt: Math.floor(Date.now() / 1000) - 2 * 3600 } : body;
      await r.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(aged) });
    });
    await page.goto(fixtureUrl);
    await scrollToWeather(page);
    await expect(weather(page)).toContainText("Rain in the last 72 hours");
    expect(served).toBe(1);
    await context.setOffline(true);
    await context.setOffline(false);
    await expect.poll(() => served).toBe(2);
    await page.unrouteAll({ behavior: "wait" }); // let the second answer finish before the test ends
  });
});

test("no third-party calls", async ({ page }) => {
  const external: string[] = [];
  page.on("request", (r) => {
    const url = new URL(r.url());
    // Our app, our CDN for map tiles and photos, and our own analytics script (it sends nothing from localhost).
    const ours = url.hostname === "localhost" || url.hostname === "tiles.trailaroo.com" || url.hostname === "lighthouse.vexto.app";
    if (url.protocol.startsWith("http") && !ours) external.push(r.url());
  });
  await page.goto(fixtureUrl);
  await scrollToWeather(page);
  await expect(weather(page)).toContainText("Rain in the last 72 hours");
  await page.getByRole("heading", { name: "About this data", exact: true }).scrollIntoViewIfNeeded();
  expect(external).toEqual([]);
});

test("the weather panel has no serious accessibility violations", async ({ page }) => {
  await page.goto(fixtureUrl);
  await scrollToWeather(page);
  await weather(page).getByText("Hour by hour", { exact: true }).click();
  await expect(weather(page).getByRole("table")).toBeVisible();
  expect(await seriousViolations(page)).toEqual([]);
});

test("no sideways scroll on a 320px phone", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 720 });
  for (const url of [fixtureUrl, "/explore"]) {
    await page.goto(url);
    await expect(page.getByRole("link", { name: "Trailaroo" })).toBeVisible();
    const { scroll, client } = await page.evaluate(() => ({ scroll: document.documentElement.scrollWidth, client: document.documentElement.clientWidth }));
    expect(scroll, url).toBeLessThanOrEqual(client);
  }
});

// Each part of the page that loads by itself: something only its code has, and what shows once it's here.
for (const [part, marker, loaded] of [
  ["the conditions", 'vote-${', (page: Page) => section(page, "Reports from hikers").getByRole("button", { name: "Report conditions" })],
  ["the reviews", '"review-q"', (page: Page) => section(page, "Reviews").getByRole("button", { name: "Write a review" })],
  ["the weather", '"weather.retry"', (page: Page) => page.locator("#wx-h ~ div .weather .meta").first()],
  ["the map", '"map-modes"', (page: Page) => page.locator(".trail-map .map-canvas")],
] as const) {
  test(`signal lost before the code for ${part} is here leaves the page up, and it loads once there's signal`, async ({ page, context }) => {
    let lost = true;
    await context.route("**/_next/static/chunks/*.js", async (route) => {
      const res = await route.fetch();
      if (!lost || !(await res.text()).includes(marker)) return route.fulfill({ response: res });
      return route.abort("internetdisconnected");
    });
    const failed = page.waitForEvent("console", (m) => m.type() === "error" && m.text().includes("Failed to load chunk")); // after its own few tries
    await page.goto(fixtureUrl);
    await page.locator({ "the conditions": "#cond-h", "the reviews": "#reviews", "the weather": "#wx-h", "the map": ".trail-map" }[part]).scrollIntoViewIfNeeded();
    await failed;
    await expect(page.getByText("Something went wrong")).toHaveCount(0);
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
    lost = false;
    await context.setOffline(true);
    await context.setOffline(false);
    await expect(loaded(page)).toBeVisible({ timeout: 10_000 });
    await context.unrouteAll({ behavior: "ignoreErrors" });
  });
}

// Weak signal: requests fail, but the phone never says it's offline, so nothing says when it's back.
for (const [part, marker, loaded] of [
  ["the weather", '"weather.retry"', (page: Page) => page.locator("#wx-h ~ div .weather .meta").first()],
  ["the map", '"map-modes"', (page: Page) => page.locator(".trail-map .map-canvas")],
] as const) {
  for (const by of ["coming back to the page", "waiting"]) {
    test(`with the phone always online, ${by} loads the code for ${part} that failed`, async ({ page, context }) => {
      await page.clock.install();
      let lost = true;
      let asked = 0;
      await context.route("**/_next/static/chunks/*.js", async (route) => {
        const res = await route.fetch();
        if (!(await res.text()).includes(marker)) return route.fulfill({ response: res });
        if (!route.request().serviceWorker()) asked++; // the page's own: the service worker stores the same files as it's set up
        return lost ? route.abort("timedout") : route.fulfill({ response: res });
      });
      const online: boolean[] = [];
      await page.exposeFunction("sawSignal", () => online.push(true));
      await page.addInitScript(() => addEventListener("online", () => (window as unknown as { sawSignal: () => void }).sawSignal()));
      const failed = () => page.waitForEvent("console", (m) => m.type() === "error" && m.text().includes("Failed to load chunk"));
      const first = failed();
      await page.goto(fixtureUrl);
      await page.locator(part === "the map" ? ".trail-map" : "#wx-h").scrollIntoViewIfNeeded();
      await page.clock.runFor(1000); // the loader's own second ask
      await first;
      if (by === "waiting") {
        const before = asked;
        await page.clock.runFor(8000);
        expect(asked).toBe(before); // not at once
        const second = failed();
        await page.clock.runFor(4000);
        await second;
        lost = false;
        await page.clock.runFor(60_000);
      } else {
        lost = false;
        await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
      }
      await expect(loaded(page)).toBeVisible({ timeout: 10_000 });
      expect(await page.evaluate(() => navigator.onLine)).toBe(true);
      expect(online).toEqual([]);
      await context.unrouteAll({ behavior: "ignoreErrors" });
    });
  }
}

test("the weather whose code can't load says so, and Try again asks for it", async ({ page, context }) => {
  await page.clock.install();
  let lost = true;
  await context.route("**/_next/static/chunks/*.js", async (route) => {
    const res = await route.fetch();
    if (!(await res.text()).includes('"weather.retry"')) return route.fulfill({ response: res });
    return lost ? route.fulfill({ status: 404 }) : route.fulfill({ response: res }); // as for a file a new release took away
  });
  let failures = 0;
  page.on("console", (m) => { if (m.type() === "error" && m.text().includes("Failed to load chunk")) failures++; });
  /** Moves the clock on until it has failed `n` times: each try asks twice, a moment apart. */
  const failed = (n: number, step = 1000) => expect.poll(async () => { await page.clock.runFor(step); return failures; }, { intervals: [100] }).toBe(n);
  await page.goto(fixtureUrl);
  await page.locator("#wx-h").scrollIntoViewIfNeeded();
  await failed(1);
  const weather = page.locator("section", { has: page.locator("#wx-h") });
  await expect(weather.getByRole("status")).toHaveText("Weather isn't available right now.");
  const again = weather.getByRole("button", { name: "Try again" });
  expect(await seriousViolations(page)).toEqual([]);
  await again.focus();
  await page.keyboard.press("Enter");
  await expect(weather.getByRole("status")).toHaveText("Loading the forecast…");
  await failed(2);
  await expect(weather.getByRole("status")).toHaveText("Weather isn't available right now.");
  await expect(again).toBeFocused();
  // Left alone, it asks a few more times and then stops.
  await failed(6, 10_000);
  for (let i = 0; i < 10; i++) {
    await page.clock.runFor(120_000);
    await page.waitForLoadState("networkidle");
  }
  expect(failures).toBe(6);
  await expect(again).toBeFocused();
  lost = false;
  await page.keyboard.press("Enter");
  await expect(weather.locator(".weather .meta").first()).toBeVisible();
  await expect(again).toHaveCount(0);
  await expect(page.locator("#wx-h")).toBeFocused();
  await context.unrouteAll({ behavior: "ignoreErrors" });
});
