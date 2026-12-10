import { readFileSync } from "node:fs";
import AxeBuilder from "@axe-core/playwright";
import { expect, type Page, test } from "@playwright/test";
import { z } from "zod";

// Core's data modules import JSON without import attributes, which Playwright's ESM loader rejects, so read the files directly.
const readJson = (path: string): unknown => JSON.parse(readFileSync(new URL(path, import.meta.url), "utf8"));
const trails = z.object({ trails: z.array(z.object({ slug: z.string(), name: z.string(), osmId: z.number() })) }).parse(readJson("../../../packages/core/data/trails.json")).trails;
const photos = z.record(z.string(), z.array(z.unknown())).parse(readJson("../../../packages/core/data/trail-photos.json"));
const geoSchema = z.object({ features: z.array(z.object({ properties: z.object({ slug: z.string() }) })) });

const seriousViolations = async (page: Page) =>
  (await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"]).analyze()).violations.filter(
    (v) => v.impact === "serious" || v.impact === "critical",
  );

test("Explore lists real trails, filters by name and opens a trail page", async ({ page }) => {
  await page.goto("/explore");
  const heading = page.locator("#count");
  await expect(heading).toBeVisible();
  const total = Number((await heading.textContent())?.match(/\d+/)?.[0]);
  expect(total).toBeGreaterThan(20);
  await expect(page.getByText(/OpenStreetMap/).first()).toBeVisible();
  expect(await seriousViolations(page)).toEqual([]);

  const firstLink = page.locator(".pcard .title-link").first();
  const name = (await firstLink.textContent()) ?? "";
  await page.getByRole("searchbox", { name: "Trails across the ACT and NSW" }).fill(name.slice(0, 6));
  await expect(heading).not.toHaveText(`${total} trails`);
  await expect(page).toHaveURL(/\?q=/);

  await page.locator(".pcard .title-link").first().click();
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
  await expect(page.getByRole("link", { name: "View or fix on OpenStreetMap" })).toHaveAttribute("href", /openstreetmap\.org\/relation\/\d+/);
  await expect(page.locator(".gh-head .pill-tag")).toHaveText(/\d.*(km|m)$/);
  expect(await seriousViolations(page)).toEqual([]);
});

test("The map loads only from our own servers (the app and tiles.trailaroo.com)", async ({ page, isMobile }) => {
  const external: string[] = [];
  page.on("request", (r) => {
    const url = new URL(r.url());
    // Our app, our tile CDN, and our own analytics script (it sends nothing from localhost).
    const ours = url.hostname === "localhost" || url.hostname === "tiles.trailaroo.com" || url.hostname === "lighthouse.vexto.app";
    if (url.protocol.startsWith("http") && !ours) external.push(r.url());
  });
  await page.goto("/explore");
  const overlay = page.waitForResponse((r) => r.url().endsWith("/trails.geojson"));
  if (isMobile) await page.getByRole("button", { name: "Map" }).click();
  await expect(page.locator(".maplibregl-canvas")).toBeVisible();
  await overlay;
  expect(external).toEqual([]);
});

test("Home explains the app and leads to Explore", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
  await expect(page.getByText(/Photo:/).first()).toBeVisible();
  expect(await seriousViolations(page)).toEqual([]);
  await page.getByLabel("Where do you want to walk?").fill("Black");
  await page.getByRole("button", { name: "Search" }).click();
  await expect(page).toHaveURL(/\/explore\?q=Black/);
  await expect(page.locator(".pcard").first()).toContainText("Black");
});

test("Home's search bar fits on a phone", async ({ page }) => {
  // The hero crops what overflows it, so check the button's edge, not the page's scroll width.
  for (const width of [320, 375]) {
    await page.setViewportSize({ width, height: 720 });
    await page.goto("/");
    const button = await page.getByRole("button", { name: "Search" }).boundingBox();
    expect(button, `${width}px`).not.toBeNull();
    expect((button?.x ?? 0) + (button?.width ?? 0), `${width}px`).toBeLessThanOrEqual(width);
  }
});

test("Length chips filter trails; someone browsing Explore isn't shown the intro strip", async ({ page }) => {
  await page.goto("/explore?len=long");
  const heading = page.locator("#count");
  // The page reads ?len=long after it loads: until then the count is every trail.
  await expect(page.getByRole("button", { name: "Any length" })).toHaveAttribute("aria-pressed", "false");
  await expect(heading).toHaveText(/^\d+ trails?$/);
  const long = Number((await heading.textContent())?.match(/\d+/)?.[0]);
  await page.getByRole("button", { name: "Any length" }).click();
  await expect(heading).not.toHaveText(`${long} trails`);
  await page.locator(".pcard .title-link").first().click();
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
  await expect(page.getByRole("link", { name: "See what it does" })).toBeHidden();
});

test("Climb chips filter trails and are kept in a shareable link", async ({ page }) => {
  await page.goto("/explore");
  const heading = page.locator("#count");
  await expect(heading).toHaveText(/^\d+ trails?$/);
  const all = Number((await heading.textContent())?.match(/\d+/)?.[0]);
  await page.getByRole("button", { name: "Over 300 m" }).click();
  await expect(page).toHaveURL(/climb=high/);
  const steepText = (await heading.textContent()) ?? "";
  const steep = Number(steepText.match(/\d+/)?.[0]);
  expect(steep).toBeGreaterThan(0);
  expect(steep).toBeLessThan(all);
  await page.reload();
  await expect(page.getByRole("button", { name: "Over 300 m" })).toHaveAttribute("aria-pressed", "true");
  await expect(heading).toHaveText(steepText); // "1 trail" or "N trails"
});

test("Someone opening a shared trail link directly gets the intro strip, and the trail first", async ({ page }) => {
  const geo = geoSchema.parse(await (await page.request.get("/trails.geojson")).json());
  await page.goto(`/trails/${geo.features[0]?.properties.slug}`);
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
  await expect(page.getByRole("link", { name: "See what it does" })).toBeVisible();
});

test("Bike trails filter to mountain-bike routes and the list grows with Show more", async ({ page }) => {
  await page.goto("/explore");
  const cards = page.locator(".pcard");
  await expect(cards).toHaveCount(24);
  await page.getByRole("button", { name: /^Show \d+ more$/ }).click();
  await expect(cards).toHaveCount(48);
  await page.getByRole("button", { name: "Bike trails" }).click();
  await expect(page).toHaveURL(/fam=bike/);
  await expect(cards.first()).toContainText("Bike trail");
  await expect(cards).toHaveCount(24); // a new filter starts from the first page again
});

test("Difficulty chips filter trails and the sort order is shareable", async ({ page }) => {
  await page.goto("/explore");
  const heading = page.locator("#count");
  const total = Number((await heading.textContent())?.match(/\d+/)?.[0]);
  await page.getByRole("group", { name: "Difficulty" }).getByRole("button", { name: "Easy" }).click();
  await expect(page).toHaveURL(/diff=easy/);
  await expect(heading).not.toHaveText(`${total} trails`);
  await expect(page.locator(".pcard .difficulty").first()).toHaveAttribute("data-level", "easy");

  await page.getByRole("combobox", { name: "Sort" }).selectOption("steepest");
  await expect(page).toHaveURL(/sort=steepest/);
  const climbs = await page.locator(".pcard .facts > span:last-child").evaluateAll((els) =>
    els.slice(0, 5).map((el) => Number(el.textContent?.match(/([\d,]+) m up/)?.[1]?.replace(",", "") ?? -1)),
  );
  expect(climbs).toEqual([...climbs].sort((a, b) => b - a));
  expect(await seriousViolations(page)).toEqual([]);
});

test("The elevation profile scrubs by keyboard and has a text version", async ({ page }) => {
  const geo = geoSchema.parse(await (await page.request.get("/trails.geojson")).json());
  await page.goto(`/trails/${geo.features[0]?.properties.slug}`);
  const slider = page.getByRole("slider").first();
  await slider.focus();
  const before = await slider.getAttribute("aria-valuetext");
  await page.keyboard.press("ArrowRight");
  await page.keyboard.press("ArrowRight");
  await expect(slider).not.toHaveAttribute("aria-valuetext", before ?? "");
  await expect(page.locator(".elevation table tr")).not.toHaveCount(0);
  expect(await seriousViolations(page)).toEqual([]);
});

test("A trail inside a park names the park, with the CAPAD credit", async ({ page }) => {
  await page.goto("/trails/black-mountain-summit-walk-11325858");
  await expect(page.locator(".gh-head .sub")).toContainText("Black Mountain Nature Reserve");
  await expect(page.getByRole("link", { name: "CAPAD 2024" })).toBeVisible();
  await page.goto("/explore?q=Black%20Mountain%20Summit");
  await expect(page.locator(".pcard .meta").first()).toContainText("Black Mountain Nature Reserve");
});

const countOf = async (page: Page) => Number(((await page.locator("#count").textContent()) ?? "").match(/\d+/)?.[0]);

test("Filters sheet narrows the list and is kept in a shareable link", async ({ page }) => {
  await page.goto("/explore");
  const total = await countOf(page);
  await page.getByRole("button", { name: "Filters", exact: true }).click();
  const sheet = page.getByRole("dialog", { name: "Filters" });
  await sheet.getByRole("group", { name: "Features" }).getByRole("button", { name: "Waterfall" }).click();
  const show = sheet.getByRole("button", { name: /^Show \d+ trails?$/ });
  const shown = Number(((await show.textContent()) ?? "").match(/\d+/)?.[0]);
  expect(shown).toBeGreaterThan(0);
  expect(shown).toBeLessThan(total);
  expect(await seriousViolations(page)).toEqual([]);
  await show.click();
  await expect(sheet).toBeHidden();
  await expect(page).toHaveURL(/feat=waterfall/);
  await expect(page.getByRole("button", { name: "Filters (1)" })).toBeVisible();
  await page.reload();
  await expect(page.locator("#count")).toHaveText(new RegExp(`^${shown} trails?$`));
  await expect(page.locator(".pcard").first()).toHaveAttribute("data-tags", /\bwaterfall\b/);
});

test("Suitability chips say they only match tagged trails, and chips without data are hidden", async ({ page }) => {
  await page.goto("/explore");
  await page.getByRole("button", { name: "Filters", exact: true }).click();
  const sheet = page.getByRole("dialog", { name: "Filters" });
  await expect(sheet.getByRole("button", { name: "Dogs allowed (where tagged)" })).toBeVisible();
  await expect(sheet.getByText("Only trails where the map data says so. A trail without data isn't marked either way.")).toBeVisible();
  await expect(sheet.getByRole("button", { name: "Wildflowers" })).toHaveCount(0);
  await expect(sheet.getByRole("button", { name: "Wildlife" })).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(sheet).toBeHidden();
  await expect(page.getByRole("button", { name: "Filters", exact: true })).toBeFocused();
});

test("Filters that match nothing offer to clear them", async ({ page }) => {
  await page.goto("/explore?feat=cave,beach&within=10");
  await expect(page.getByText("No trails match these filters.")).toBeVisible();
  await page.getByRole("button", { name: "Clear filters" }).click();
  await expect(page).not.toHaveURL(/feat=/);
  expect(await countOf(page)).toBeGreaterThan(20);
});

test("Newest sort is offered; Most relevant only while searching, and then by default", async ({ page }) => {
  await page.goto("/explore");
  const sort = page.getByRole("combobox", { name: "Sort" });
  await expect(sort.locator("option", { hasText: "Newest" })).toHaveCount(1);
  await expect(sort.locator("option", { hasText: "Most relevant" })).toHaveCount(0);
  await page.goto("/explore?q=mount");
  await expect(sort).toHaveValue("relevant");
});

const kmAway = async (page: Page) => Number(((await page.locator(".pcard .meta").first().textContent()) ?? "").match(/([\d.,]+) km away/)?.[1]?.replace(",", ""));
const noLocationInUrl = (page: Page) => expect(page.url()).not.toMatch(/-35\.|149\.|-33\.|144\./);

test("Use my location sorts trails from the device and is remembered", async ({ page, context }) => {
  await context.grantPermissions(["geolocation"]);
  await context.setGeolocation({ latitude: -35.2708, longitude: 149.1567 }); // Mount Ainslie
  await page.goto("/explore");
  await page.getByRole("button", { name: "Change" }).click();
  await page.getByRole("dialog", { name: "Show trails near" }).getByRole("button", { name: /Use my location/ }).click();
  await expect(page.locator(".where")).toContainText("Near your location");
  expect(await kmAway(page)).toBeLessThan(5);
  await page.reload();
  await expect(page.locator(".where")).toContainText("Near your location");
  noLocationInUrl(page);
});

test("A remembered GPS location is refreshed on the next visit, not reused", async ({ page, context }) => {
  await context.grantPermissions(["geolocation"]);
  await context.setGeolocation({ latitude: -33.71, longitude: 150.31 }); // Katoomba
  await page.goto("/explore");
  await page.getByRole("button", { name: "Change" }).click();
  await page.getByRole("dialog", { name: "Show trails near" }).getByRole("button", { name: /Use my location/ }).click();
  await expect(page.locator(".where")).toContainText("Near your location");
  const firstTitle = page.locator(".pcard .title-link").first();
  const nearKatoomba = await firstTitle.textContent();
  await context.setGeolocation({ latitude: -35.2708, longitude: 149.1567 }); // a week later, in Canberra
  await page.reload();
  await expect(page.locator(".where")).toContainText("Near your location");
  await expect(firstTitle).not.toHaveText(nearKatoomba ?? "");
  await expect(page.locator(".pcard .meta").first()).not.toContainText("Blue Mountains");
});

test("GPS outside the region keeps trails sorted from Canberra", async ({ page, context }) => {
  await context.grantPermissions(["geolocation"]);
  await context.setGeolocation({ latitude: -37.81, longitude: 144.96 }); // Melbourne
  await page.goto("/explore");
  await page.getByRole("button", { name: "Change" }).click();
  const sheet = page.getByRole("dialog", { name: "Show trails near" });
  await sheet.getByRole("button", { name: /Use my location/ }).click();
  await expect(sheet.getByText("You're outside the ACT and NSW, so trails are sorted from Canberra.")).toBeVisible();
  await expect(page.locator(".where")).toContainText("Near Canberra");
  noLocationInUrl(page);
});

test("GPS turned off says so and keeps Canberra", async ({ page }) => {
  await page.goto("/explore");
  await page.getByRole("button", { name: "Change" }).click();
  const sheet = page.getByRole("dialog", { name: "Show trails near" });
  await sheet.getByRole("button", { name: /Use my location/ }).click();
  await expect(sheet.getByText(/Location is off for this site/)).toBeVisible();
  await expect(page.locator(".where")).toContainText("Near Canberra");
});

test("A slow GPS fix doesn't undo a place chosen while it was coming", async ({ page }) => {
  await page.addInitScript(() => {
    const slow: Geolocation["getCurrentPosition"] = (ok) => {
      setTimeout(() => ok({ coords: { latitude: -33.71, longitude: 150.31 } } as GeolocationPosition), 1500); // Katoomba
    };
    Object.defineProperty(navigator.geolocation, "getCurrentPosition", { value: slow });
  });
  await page.goto("/explore");
  await page.getByRole("button", { name: "Change" }).click();
  const sheet = page.getByRole("dialog", { name: "Show trails near" });
  await sheet.getByRole("button", { name: /Use my location/ }).click();
  await sheet.getByRole("button", { name: /^Home area: Canberra/ }).click();
  await page.waitForTimeout(2000);
  await expect(page.locator(".where")).toContainText("Near Canberra");
  await page.reload();
  await expect(page.locator(".where")).toContainText("Near Canberra");
});

test.describe(() => {
// page.route can't see requests the service worker answers, so the simulated failure only works without it.
test.use({ serviceWorkers: "block" });
test("The place list loads again after a failed first try", async ({ page }) => {
  let fail = true;
  await page.route("**/places.json", (route) => (fail ? route.abort() : route.continue()));
  await page.goto("/explore");
  await page.getByRole("button", { name: "Change" }).click();
  const sheet = page.getByRole("dialog", { name: "Show trails near" });
  await sheet.getByRole("searchbox", { name: "Type a town or suburb" }).fill("Katoomba");
  await expect(sheet.getByText("Places couldn't load. Trails still search.")).toBeVisible();
  await sheet.getByRole("button", { name: "Close" }).click();
  await expect(sheet).toBeHidden();
  fail = false;
  await page.getByRole("button", { name: "Change" }).click();
  await expect(sheet.getByRole("button", { name: /^Katoomba Town or suburb/ })).toBeVisible();
});
});

test("A typed place moves the location", async ({ page }) => {
  await page.goto("/explore");
  await page.getByRole("button", { name: "Change" }).click();
  const sheet = page.getByRole("dialog", { name: "Show trails near" });
  await sheet.getByRole("searchbox", { name: "Type a town or suburb" }).fill("Katoomba");
  await sheet.getByRole("button", { name: /^Katoomba Town or suburb/ }).click();
  await expect(sheet).toBeHidden();
  await expect(page.locator(".where")).toContainText("Near Katoomba");
  expect(await kmAway(page)).toBeLessThan(30);
  noLocationInUrl(page);
});

test("Explore works when device storage is blocked", async ({ page }) => {
  await page.addInitScript(() => {
    const blocked = () => { throw new DOMException("blocked", "SecurityError"); };
    Storage.prototype.getItem = blocked;
    Storage.prototype.setItem = blocked;
  });
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto("/explore");
  expect(await countOf(page)).toBeGreaterThan(20);
  await page.getByRole("button", { name: "Change" }).click();
  const sheet = page.getByRole("dialog", { name: "Show trails near" });
  await sheet.getByRole("searchbox", { name: "Type a town or suburb" }).fill("Katoomba");
  await sheet.getByRole("button", { name: /^Katoomba Town or suburb/ }).click();
  await expect(page.locator(".where")).toContainText("Near Katoomba");
  expect(errors).toEqual([]);
});

const searchBox = (page: Page) => page.getByRole("searchbox", { name: "Trails across the ACT and NSW" });
const panel = (page: Page) => page.getByRole("region", { name: "Search suggestions" });
/** Typing before React hydrates sets the box but opens no suggestions, so retry the first search after a page load until they show. */
async function search(page: Page, text: string) {
  await expect(async () => {
    await searchBox(page).fill("");
    await searchBox(page).fill(text);
    await expect(panel(page)).toBeVisible({ timeout: 1000 });
  }).toPass({ timeout: 10_000 });
}

test("Search groups trails and places, and copes with a typo", async ({ page }) => {
  await page.goto("/explore");
  await search(page, "tidbin");
  await expect(panel(page).getByRole("heading", { name: "Trails" })).toBeVisible();
  await expect(panel(page).getByRole("heading", { name: "Parks" })).toBeVisible();
  await expect(panel(page).getByRole("button", { name: /^Tidbinbilla Nature Reserve/ })).toBeVisible();
  await expect(panel(page).getByRole("link", { name: /Devils Gap Loop/ })).toBeVisible();
  await searchBox(page).fill("tidbinbila");
  await expect(panel(page).getByRole("button", { name: /^Tidbinbilla Nature Reserve/ })).toBeVisible();
  await searchBox(page).fill("zzqqxx");
  await expect(panel(page).getByText("No trails or places match “zzqqxx”. Check the spelling or try a shorter name.")).toBeVisible();
  expect(await seriousViolations(page)).toEqual([]);
});

test("Picking a park moves the location and is kept in recent searches", async ({ page }) => {
  await page.goto("/explore");
  await search(page, "namadgi");
  await panel(page).getByRole("button", { name: /^Namadgi National Park/ }).click();
  await expect(searchBox(page)).toHaveValue("");
  await expect(page.locator(".where")).toContainText("Near Namadgi National Park");
  await searchBox(page).click();
  const recent = panel(page).getByRole("region", { name: "Recent searches" });
  await expect(recent.getByRole("button", { name: /Namadgi National Park/ })).toBeVisible();
  await recent.getByRole("button", { name: "Clear" }).click();
  await expect(recent).toBeHidden();
});

test("Last viewed lists trails opened on this device", async ({ page }) => {
  await page.goto("/explore");
  const name = (await page.locator(".pcard .title-link").first().textContent()) ?? "";
  await page.locator(".pcard .title-link").first().click();
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(name);
  await page.goto("/explore");
  await searchBox(page).click();
  const viewed = panel(page).getByRole("region", { name: "Last viewed" });
  await expect(viewed.getByRole("link", { name: new RegExp(name) })).toBeVisible();
  await viewed.getByRole("button", { name: "Clear" }).click();
  await expect(viewed).toBeHidden();
});

test("Last viewed skips trails that no longer exist", async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("last-viewed", JSON.stringify([{ slug: "gone-1", name: "Gone Trail", at: 0 }])));
  await page.goto("/explore");
  await searchBox(page).click();
  await expect(panel(page)).toBeVisible();
  await expect(panel(page).getByText("Gone Trail")).toHaveCount(0);
});

test("Search results are reachable by keyboard and Escape closes them", async ({ page }) => {
  await page.goto("/explore");
  await search(page, "tidbin");
  await expect(panel(page).getByRole("link").first()).toBeVisible();
  for (let i = 0; i < 4 && !(await panel(page).getByRole("link").first().evaluate((el) => el === document.activeElement)); i++) await page.keyboard.press("Tab");
  await expect(panel(page).getByRole("link").first()).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(panel(page)).toBeHidden();
  await expect(searchBox(page)).toBeFocused();
});

test("Closing search suggestions with the Close button hands focus back to the box", async ({ page }) => {
  await page.goto("/explore");
  await search(page, "tidbin");
  await panel(page).getByRole("button", { name: "Close search suggestions" }).focus();
  await page.keyboard.press("Enter");
  await expect(panel(page)).toBeHidden();
  await expect(searchBox(page)).toBeFocused();
});

test("Search runs on the device: typing only loads our own place list", async ({ page }) => {
  await page.goto("/explore");
  const requests: string[] = [];
  page.on("request", (r) => requests.push(r.url()));
  await search(page, "katoomba");
  await expect(panel(page).getByRole("button", { name: /^Katoomba Town or suburb/ })).toBeVisible();
  // The map's tiles, on desktop, and our own analytics script (it sends nothing from localhost).
  const ours = (u: URL) => u.hostname === "localhost" || u.hostname === "tiles.trailaroo.com" || u.hostname === "lighthouse.vexto.app";
  expect(requests.map((u) => new URL(u)).filter((u) => u.protocol.startsWith("http") && !ours(u))).toEqual([]);
  expect(requests.some((u) => u.endsWith("/places.json"))).toBe(true);
  expect(requests.some((u) => /katoomba/i.test(u))).toBe(false);
});

test.describe("Explore map", () => {
  test.skip(({ isMobile }) => isMobile, "the map sits beside the list on desktop");
  const map = (page: Page) => page.locator(".ex-map .map-canvas");

  test("The map shows the same trails as the list, following the filters", async ({ page }) => {
    await page.goto("/explore");
    await expect(map(page)).toHaveAttribute("data-trail-count", String(await countOf(page)));
    await page.goto("/explore?feat=waterfall");
    await expect(map(page)).toHaveAttribute("data-trail-count", String(await countOf(page)));
    await page.goto("/explore?feat=cave,beach&within=10");
    await expect(map(page)).toHaveAttribute("data-trail-count", "0");
  });

  test("Search this area narrows the list to the map's view, and can be undone", async ({ page }) => {
    await page.goto("/explore");
    await expect(map(page)).toHaveAttribute("data-center", /,/);
    const total = await countOf(page);
    const canvas = page.locator(".ex-map .maplibregl-canvas");
    const box = await canvas.boundingBox();
    if (!box) throw new Error("no map");
    // Zoom in with the wheel: a move the person made, unlike the map fitting itself to a place.
    await page.mouse.move(box.x + box.width / 2, box.y + 120);
    await page.mouse.wheel(0, -400);
    await page.getByRole("button", { name: "Search this area" }).click();
    const undo = page.getByRole("button", { name: "In this map area: show all trails again" });
    await expect(undo).toBeVisible();
    const inArea = await countOf(page);
    expect(inArea).toBeLessThan(total);
    await expect(map(page)).toHaveAttribute("data-trail-count", String(inArea));
    await undo.click();
    await expect(page.locator("#count")).toHaveText(`${total} trails`);
  });

  test("Zooming with the map's buttons also offers Search this area", async ({ page }) => {
    await page.goto("/explore");
    await expect(map(page)).toHaveAttribute("data-center", /,/);
    await page.getByRole("button", { name: "Zoom in" }).click();
    await expect(page.getByRole("button", { name: "Search this area" })).toBeVisible();
  });

  test("Hovering a card highlights its route on the map", async ({ page }) => {
    await page.goto("/explore");
    await expect(map(page)).toHaveAttribute("data-center", /,/);
    const card = page.locator(".pcard").first();
    const slug = ((await card.locator(".title-link").getAttribute("href")) ?? "").replace("/trails/", "");
    await card.hover();
    await expect(map(page)).toHaveAttribute("data-highlight", slug);
    await page.locator("#count").hover();
    await expect(map(page)).toHaveAttribute("data-highlight", "");
  });

  test("A highlighted route goes out when its trail leaves the list", async ({ page }) => {
    await page.goto("/explore?len=long");
    await expect(map(page)).toHaveAttribute("data-center", /,/);
    const slug = ((await page.locator(".pcard .title-link").first().getAttribute("href")) ?? "").replace("/trails/", "");
    await page.evaluate((s) => window.dispatchEvent(new CustomEvent("trail-highlight", { detail: s })), slug);
    await expect(map(page)).toHaveAttribute("data-highlight", slug);
    await page.getByRole("button", { name: /^Under 5 km/ }).click();
    await expect(map(page)).toHaveAttribute("data-highlight", "");
  });

  test("Choosing a place moves the map there", async ({ page }) => {
    await page.goto("/explore");
    await expect(map(page)).toHaveAttribute("data-center", /,/);
    await page.getByRole("button", { name: "Change" }).click();
    const sheet = page.getByRole("dialog", { name: "Show trails near" });
    await sheet.getByRole("searchbox", { name: "Type a town or suburb" }).fill("Katoomba");
    await sheet.getByRole("button", { name: /^Katoomba Town or suburb/ }).click();
    await expect.poll(async () => {
      const [lon, lat] = ((await map(page).getAttribute("data-center")) ?? "0,0").split(",").map(Number);
      return Math.abs((lon ?? 0) - 150.31) < 0.2 && Math.abs((lat ?? 0) + 33.71) < 0.2;
    }).toBe(true);
  });
});

test("A card with several photos steps through them without opening the trail", async ({ page }) => {
  const withPhotos = trails.find((t) => (photos[String(t.osmId)]?.length ?? 0) >= 2);
  test.skip(!withPhotos, "No trail has 2 or more picked photos yet (pnpm data:photos); a card only gets the carousel with 2+.");
  // Search for it by name: Explore shows the nearest trails first, so it may not be on the first page.
  await page.goto(`/explore?q=${encodeURIComponent(withPhotos?.name ?? "")}`);
  const card = page.locator(".pcard", { has: page.locator(`a.title-link[href="/trails/${withPhotos?.slug}"]`) });
  const carousel = card.getByRole("region", { name: /^Photos of / });
  const count = carousel.locator(".photo-count");
  await expect(count).toHaveText(/^1 of \d+$/);
  await expect(carousel.locator(".credit")).toHaveCount(0);
  await expect(async () => {
    await carousel.getByRole("button", { name: /^Next photo of / }).click();
    await expect(count).toHaveText(/^2 of \d+$/, { timeout: 1000 });
  }).toPass({ timeout: 10_000 });
  await expect(page).toHaveURL(/\/explore/);
  await card.locator(".title-link").click();
  await expect(page).toHaveURL(new RegExp(`/trails/${withPhotos?.slug}`));
});
