// Maps with tiles on the phone, on weak signal and with none. Tile requests are routed here and the phone's database
// is written from the page, so nothing depends on the real tile server. "No signal" is navigator.onLine stubbed false.
import { type BrowserContext, expect, type Locator, type Page, type Request, test } from "@playwright/test";
import { z } from "zod";
import { tilesAround } from "../../../packages/core/src/tile-cover";
import { FIXTURE_SLUG } from "./fixtures";
import { startGps, walk } from "./gps";
import { landArchive, squareTile } from "./map-file";

test.use({ serviceWorkers: "block" }); // so every tile request reaches the route

const positionSchema = z.tuple([z.number(), z.number()]);
type Position = z.infer<typeof positionSchema>;
const trailSchema = z.object({ lines: z.array(z.array(positionSchema)).min(1) });
const TILES = "https://tiles.trailaroo.com/**";
const START: Position = [149.1244, -35.3082]; // Parliament House: in the region, away from the fixture trail
const trailUrl = `/trails/${FIXTURE_SLUG}`;
const trailMap = (page: Page) => page.locator(".trail-map .map-canvas");
const recordMap = (page: Page) => page.locator(".live-map .map-canvas");
const flyButton = (page: Page) => page.getByRole("button", { name: "3D flyover", exact: true });
const offlineMessage = (page: Page) => page.getByText("The map needs a connection.");

/** What the phone holds is water, and what the tile server sends is land, so the two can be told apart. */
const STORED_TILE = squareTile("water");

/**
 * A tile server that fails every request until `up` is called, then serves the basemap until `down`. `weak`: the map file's
 * header still answers, and no tile does. `refused`: the byte range of each tile
 * asked for and not given while weak. `asked`: every request so far; `open`: those the page has no answer to yet.
 */
async function tileServer(page: Page): Promise<{ up: () => void; down: () => void; weak: () => void; refused: string[]; asked: () => number; open: () => number }> {
  const archive = landArchive();
  let working = false;
  let tiles = true;
  const refused: string[] = [];
  let asked = 0;
  const open = new Set<Request>();
  page.on("request", (r) => { if (r.url().startsWith(TILES.replace("**", ""))) { asked++; open.add(r); } });
  page.on("requestfinished", (r) => open.delete(r));
  page.on("requestfailed", (r) => open.delete(r));
  await page.route(TILES, (route) => {
    const [range, from, to] = /bytes=(\d+)-(\d+)/.exec(route.request().headers().range ?? "") ?? [];
    if (!working || !route.request().url().endsWith("basemap.pmtiles")) return route.abort();
    if (!tiles && from !== "0") {
      refused.push(range ?? "");
      return route.abort();
    }
    return route.fulfill({ status: 206, body: archive.subarray(Number(from), Number(to) + 1), headers: { "access-control-allow-origin": "*" } });
  });
  return { up: () => { working = tiles = true; }, down: () => { working = false; }, weak: () => { working = true; tiles = false; }, refused, asked: () => asked, open: () => open.size };
}

/** A tile server that never answers: weak signal. */
const hang = (page: Page) => page.route(TILES, () => {});

/** Lets the test say whether the browser has a connection; it starts from `sessionStorage.noSignal`. */
const stubOnline = (page: Page) =>
  page.addInitScript(() => {
    let online = !sessionStorage.getItem("noSignal");
    Object.defineProperty(navigator, "onLine", { get: () => online });
    Object.assign(window, { signalBack: () => { online = true; window.dispatchEvent(new Event("online")); }, signalLost: () => { online = false; window.dispatchEvent(new Event("offline")); } });
  });
const signalBack = (page: Page) => page.evaluate(() => (window as unknown as { signalBack(): void }).signalBack());
const signalLost = (page: Page) => page.evaluate(() => (window as unknown as { signalLost(): void }).signalLost());

/** A download covering `at`: water at every zoom near it, up to `maxZoom`. The app must already have made the database. */
async function seed(page: Page, at: Position, maxZoom = 14): Promise<void> {
  const tiles = tilesAround([[at]], 2000, maxZoom).map((t) => t.join("/"));
  await expect.poll(() => page.evaluate(async () => (await indexedDB.databases()).map((d) => d.name))).toContain("trailaroo-offline");
  await page.evaluate(
    ({ tiles, water }) =>
      new Promise<void>((done, fail) => {
        const open = indexedDB.open("trailaroo-offline");
        open.onerror = () => fail(open.error);
        open.onsuccess = () => {
          const tx = open.result.transaction(["downloads", "tiles", "headers"], "readwrite");
          tx.objectStore("downloads").put({ osmId: 1, slug: "seeded", name: "Seeded", addedAt: 1, active: { basemap: "b", terrain: "t", at: 1 } });
          for (const [version, file] of [["b", "basemap"], ["t", "terrain"]]) tx.objectStore("headers").put({ key: `${version}|${file}`, minzoom: 0, maxzoom: file === "basemap" ? 14 : 11, bounds: [140, -40, 155, -28] });
          for (const tile of tiles) {
            tx.objectStore("tiles").put({ key: `b|basemap|${tile}`, data: new Uint8Array(water).buffer });
            tx.objectStore("tiles").put({ key: `t|terrain|${tile}`, data: new ArrayBuffer(0) });
          }
          tx.oncomplete = () => { open.result.close(); done(); };
        };
      }),
    { tiles, water: STORED_TILE },
  );
}

/** Whether the map's pixel at this share of its width and height is `colour` (a CSS colour or token). */
async function pixelIs(page: Page, map: ReturnType<typeof recordMap>, x: number, y: number, colour: string): Promise<boolean> {
  const png = (await map.screenshot()).toString("base64");
  return page.evaluate(
    async ({ png, x, y, colour }) => {
      const image = await createImageBitmap(await (await fetch(`data:image/png;base64,${png}`)).blob());
      const g = new OffscreenCanvas(image.width, image.height).getContext("2d");
      if (!g) return false;
      g.drawImage(image, 0, 0);
      const got = g.getImageData(Math.floor(image.width * x), Math.floor(image.height * y), 1, 1).data;
      g.fillStyle = colour.startsWith("--") ? getComputedStyle(document.documentElement).getPropertyValue(colour).trim() : colour;
      g.fillRect(0, 0, 1, 1);
      const want = g.getImageData(0, 0, 1, 1).data;
      return [0, 1, 2].every((i) => Math.abs((got[i] ?? 0) - (want[i] ?? 0)) <= 3);
    },
    { png, x, y, colour },
  );
}
const ME = "#2F80ED"; // record-map.tsx: the position dot

/** From the next load, the app's read of the downloads waits until `releaseDatabase`: a phone slow to answer. */
async function holdDatabase(page: Page): Promise<void> {
  await page.addInitScript(() => {
    if (!sessionStorage.getItem("holdDatabase")) return;
    const getAll = IDBObjectStore.prototype.getAll;
    IDBObjectStore.prototype.getAll = function (...args) {
      if (this.name === "downloads") Object.assign(window, { databaseAsked: true });
      return getAll.apply(this, args);
    };
    const open = indexedDB.open("trailaroo-offline");
    open.onsuccess = () => {
      const store = open.result.transaction("downloads", "readwrite").objectStore("downloads");
      const hold = () => { if (!(window as unknown as { release?: boolean }).release) store.count().onsuccess = hold; };
      hold();
    };
  });
}
/** Waits until the app has asked the held database for its downloads. */
const databaseAsked = (page: Page) => page.waitForFunction(() => "databaseAsked" in window);
const releaseDatabase = (page: Page) => page.evaluate(() => Object.assign(window, { release: true }));

/** The middle of the fixture trail's map, once the page has it. */
async function trailMiddle(page: Page): Promise<Position> {
  const res = await page.request.get(`/v1/trails/${FIXTURE_SLUG}`);
  expect(res.ok()).toBe(true);
  const points = trailSchema.parse(await res.json()).lines.flat();
  const mid = (i: 0 | 1) => (Math.min(...points.map((p) => p[i])) + Math.max(...points.map((p) => p[i]))) / 2;
  return [mid(0), mid(1)];
}

/** Opens the trail page once, so the app makes its database, then stores a download there. */
async function downloadTrail(page: Page, maxZoom?: number): Promise<void> {
  await page.goto(trailUrl);
  await trailMap(page).scrollIntoViewIfNeeded();
  await expect(page.locator(".trail-map canvas")).toBeVisible();
  await seed(page, await trailMiddle(page), maxZoom);
}

test("the record map shows where you are while no tile ever arrives", async ({ page, context }) => {
  await hang(page);
  await startGps(context, page, START);
  await page.goto("/record");
  await page.getByRole("button", { name: "Start recording" }).click();
  await expect.poll(async () => { await page.clock.runFor(1000); return pixelIs(page, recordMap(page), 0.5, 0.5, ME); }, { timeout: 20_000 }).toBe(true);
  await expect(recordMap(page).locator("..").locator(".map-status")).toHaveCount(0);
});

test("a trail map with tiles on the phone is ready though one in view never arrives", async ({ page }) => {
  await hang(page);
  await downloadTrail(page);
  await page.reload();
  await trailMap(page).scrollIntoViewIfNeeded();
  await expect(flyButton(page)).toBeVisible();
  await expect(page.locator(".trail-map .map-status")).toHaveCount(0);
});

test("a trail map opened from the phone draws the rest when signal returns", async ({ page }) => {
  await stubOnline(page);
  const server = await tileServer(page);
  await downloadTrail(page, 8); // so what's in view still has to be fetched
  await page.evaluate(() => sessionStorage.setItem("noSignal", "1"));
  await page.reload();
  await trailMap(page).scrollIntoViewIfNeeded();
  await expect(page.locator(".trail-map .map-status")).toHaveCount(0);
  await expect(offlineMessage(page)).toHaveCount(0);
  await page.waitForTimeout(1000); // the failures settle
  expect(await pixelIs(page, trailMap(page), 0.1, 0.5, "--map-land")).toBe(false);
  const canvas = await page.locator(".trail-map canvas").elementHandle();
  server.up();
  await signalBack(page);
  await expect.poll(() => pixelIs(page, trailMap(page), 0.1, 0.5, "--map-land")).toBe(true);
  expect(await canvas?.evaluate((c) => c.isConnected)).toBe(true); // the same map, not a new one
});

test("the record map draws from the phone with no signal, and carries on in place when it returns", async ({ page, context }) => {
  await stubOnline(page);
  const server = await tileServer(page);
  await downloadTrail(page);
  await seed(page, START);
  await page.evaluate(() => sessionStorage.setItem("noSignal", "1"));
  await startGps(context, page, START);
  await page.goto("/record");
  await page.getByRole("button", { name: "Start recording" }).click();
  await expect.poll(async () => { await page.clock.runFor(1000); return pixelIs(page, recordMap(page), 0.5, 0.5, ME); }, { timeout: 20_000 }).toBe(true);
  expect(await pixelIs(page, recordMap(page), 0.3, 0.3, "--map-water")).toBe(true);
  await expect(offlineMessage(page)).toHaveCount(0);
  const canvas = await page.locator(".live-map canvas").elementHandle();
  // Zoomed out past what's stored, so there is something to fetch.
  for (let i = 0; i < 4; i++) {
    await page.locator(".live-map").getByRole("button", { name: "Zoom out" }).click();
    await page.clock.runFor(1000);
  }
  expect(await pixelIs(page, recordMap(page), 0.01, 0.5, "--map-land")).toBe(false);
  server.up();
  await signalBack(page);
  await expect.poll(async () => { await page.clock.runFor(1000); return pixelIs(page, recordMap(page), 0.01, 0.5, "--map-land"); }).toBe(true);
  expect(await canvas?.evaluate((c) => c.isConnected)).toBe(true);
});

test("signal returning while the phone's database is still answering leaves no offline message", async ({ page }) => {
  await stubOnline(page);
  await page.route(TILES, (route) => route.abort());
  await holdDatabase(page);
  await page.goto(trailUrl);
  await trailMap(page).scrollIntoViewIfNeeded();
  await expect(page.locator(".trail-map canvas")).toBeVisible();
  await page.evaluate(() => { sessionStorage.setItem("noSignal", "1"); sessionStorage.setItem("holdDatabase", "1"); });
  await page.reload();
  await trailMap(page).scrollIntoViewIfNeeded();
  await expect(page.locator(".trail-map .map-status")).toHaveText("Loading map…");
  await databaseAsked(page);
  await signalBack(page);
  await releaseDatabase(page);
  await expect(page.locator(".trail-map canvas")).toBeVisible();
  // These need a map that isn't marked offline.
  await expect(page.locator(".trail-map .map-colour")).toBeVisible();
  await expect(flyButton(page)).toBeVisible();
  await expect(offlineMessage(page)).toHaveCount(0);
});

// Longer than the app waits before it also tries the network, which with no signal fails at once.
const SLOW_MS = 3000;

test("signal returning while the phone's database stays silent still gives an online map", async ({ page }) => {
  await stubOnline(page);
  await page.route(TILES, (route) => route.abort());
  await holdDatabase(page);
  await page.goto(trailUrl);
  await trailMap(page).scrollIntoViewIfNeeded();
  await expect(page.locator(".trail-map canvas")).toBeVisible();
  await page.evaluate(() => { sessionStorage.setItem("noSignal", "1"); sessionStorage.setItem("holdDatabase", "1"); });
  await page.reload();
  await trailMap(page).scrollIntoViewIfNeeded();
  await expect(page.locator(".trail-map .map-status")).toHaveText("Loading map…");
  await databaseAsked(page);
  await signalBack(page);
  await page.waitForTimeout(SLOW_MS);
  // The database still hasn't answered.
  await expect(page.locator(".trail-map canvas")).toBeVisible();
  await expect(page.locator(".trail-map .map-colour")).toBeVisible();
  await expect(offlineMessage(page)).toHaveCount(0);
  await releaseDatabase(page);
  await expect(flyButton(page)).toBeVisible();
});

test("with no signal, a trail map draws from the phone though its database is slow", async ({ page }) => {
  await stubOnline(page);
  await page.route(TILES, (route) => route.abort());
  await holdDatabase(page);
  await downloadTrail(page);
  await page.evaluate(() => { sessionStorage.setItem("noSignal", "1"); sessionStorage.setItem("holdDatabase", "1"); });
  await page.reload();
  await trailMap(page).scrollIntoViewIfNeeded();
  await page.waitForTimeout(SLOW_MS);
  await expect(offlineMessage(page)).toHaveCount(1); // said while the phone is still answering
  await releaseDatabase(page);
  await expect.poll(() => pixelIs(page, trailMap(page), 0.1, 0.5, "--map-water")).toBe(true);
  await expect(offlineMessage(page)).toHaveCount(0);
});

test("with no signal, the record map draws from the phone though its database is slow", async ({ page, context }) => {
  await stubOnline(page);
  await page.route(TILES, (route) => route.abort());
  await holdDatabase(page);
  await downloadTrail(page);
  await seed(page, START);
  await page.evaluate(() => { sessionStorage.setItem("noSignal", "1"); sessionStorage.setItem("holdDatabase", "1"); });
  await startGps(context, page, START);
  await page.goto("/record");
  await page.getByRole("button", { name: "Start recording" }).click();
  await expect.poll(async () => { await page.clock.runFor(1000); return pixelIs(page, recordMap(page), 0.5, 0.5, ME); }, { timeout: 20_000 }).toBe(true);
  await page.waitForTimeout(SLOW_MS);
  await releaseDatabase(page);
  await expect.poll(async () => { await page.clock.runFor(1000); return pixelIs(page, recordMap(page), 0.3, 0.3, "--map-water"); }).toBe(true);
  await expect(offlineMessage(page)).toHaveCount(0);
});

const recordWords = (page: Page) => page.locator(".live-map .map-status");
/** Some seconds of recording, with time for what the map asks for to arrive or fail. */
async function settle(page: Page): Promise<void> {
  for (let i = 0; i < 5; i++) {
    await page.clock.runFor(1000);
    await page.waitForTimeout(150);
  }
}
/** Whether the record map ever said it needs a connection, from the next load on. */
async function noteWords(page: Page): Promise<() => Promise<boolean>> {
  await page.addInitScript(() => {
    new MutationObserver(() => {
      if (document.querySelector(".live-map .map-status")?.textContent?.includes("needs a connection")) Object.assign(window, { saidOffline: true });
    }).observe(document, { childList: true, subtree: true, characterData: true });
  });
  return () => page.evaluate(() => "saidOffline" in window);
}
const recordMapIs = (page: Page, x: number, y: number, colour: string) =>
  expect.poll(async () => { await page.clock.runFor(1000); return pixelIs(page, recordMap(page), x, y, colour); }, { timeout: 20_000 }).toBe(true);

for (const [what, url] of [["following a trail", `/record?trail=${FIXTURE_SLUG}`], ["following none", "/record"]] as const) {
  test(`with no signal and nothing stored, the record map keeps saying so until signal returns: ${what}`, async ({ page, context }) => {
    await page.addInitScript(() => sessionStorage.setItem("noSignal", "1"));
    await stubOnline(page);
    const server = await tileServer(page);
    await startGps(context, page, START);
    await page.goto(url);
    await page.getByRole("button", { name: "Start recording" }).click();
    await settle(page);
    await expect(recordWords(page)).toContainText("The map needs a connection.");
    // A little further on: new positions change nothing, and still show.
    await context.setGeolocation({ longitude: START[0] + 0.002, latitude: START[1], accuracy: 5 });
    await settle(page);
    await expect(recordWords(page)).toContainText("The map needs a connection.");
    await recordMapIs(page, 0.5, 0.5, ME);
    server.up();
    await signalBack(page);
    await recordMapIs(page, 0.3, 0.3, "--map-land");
    await expect(recordWords(page)).toHaveCount(0);
  });
}

test("the record map says nothing of a connection over a stored map, or where only part of it is stored", async ({ page, context }) => {
  await stubOnline(page);
  await tileServer(page);
  await downloadTrail(page);
  await seed(page, START);
  await page.evaluate(() => sessionStorage.setItem("noSignal", "1"));
  const said = await noteWords(page);
  await startGps(context, page, START);
  await page.goto("/record");
  await page.getByRole("button", { name: "Start recording" }).click();
  await recordMapIs(page, 0.3, 0.3, "--map-water");
  // Zoomed out past what's stored: its tiles fail around the ones that are there.
  for (let i = 0; i < 3; i++) await page.locator(".live-map").getByRole("button", { name: "Zoom out" }).click();
  await settle(page);
  await recordMapIs(page, 0.45, 0.45, "--map-water");
  expect(await said()).toBe(false);
});

test("the record map says nothing of a connection over a map drawn before signal went", async ({ page, context }) => {
  await stubOnline(page);
  const server = await tileServer(page);
  server.up();
  const said = await noteWords(page);
  await startGps(context, page, START);
  await page.goto("/record");
  await page.getByRole("button", { name: "Start recording" }).click();
  await recordMapIs(page, 0.3, 0.3, "--map-land");
  server.down();
  await signalLost(page);
  // On to where some of the view was never loaded.
  await context.setGeolocation({ longitude: START[0] + 0.02, latitude: START[1], accuracy: 5 });
  await settle(page);
  await recordMapIs(page, 0.5, 0.5, ME);
  expect(await said()).toBe(false);
});

test("the record map says it needs a connection when its tiles failed before signal went", async ({ page, context }) => {
  await stubOnline(page);
  const server = await tileServer(page);
  await startGps(context, page, START);
  await page.goto("/record");
  await page.getByRole("button", { name: "Start recording" }).click();
  await settle(page);
  await expect(recordWords(page)).toHaveCount(0); // there is a connection
  await signalLost(page);
  await settle(page);
  await expect(recordWords(page)).toContainText("The map needs a connection.");
  server.up();
  await signalBack(page);
  await recordMapIs(page, 0.3, 0.3, "--map-land");
  await expect(recordWords(page)).toHaveCount(0);
});

test("signal returning asks for the map again only after something failed, and once", async ({ page, context }) => {
  await stubOnline(page);
  const server = await tileServer(page);
  server.up();
  let asked = 0;
  page.on("request", (r) => { if (r.url().endsWith("basemap.pmtiles")) asked++; });
  await page.route("**/terrain.pmtiles", () => {}); // never answers, so only the basemap can fail
  await startGps(context, page, START);
  await page.goto("/record");
  await page.getByRole("button", { name: "Start recording" }).click();
  await recordMapIs(page, 0.3, 0.3, "--map-land");
  await settle(page);
  const blip = async () => {
    const before = asked;
    await signalLost(page);
    await signalBack(page);
    await settle(page);
    return asked - before;
  };
  expect(await blip()).toBe(0); // nothing had failed
  server.down();
  const zoomOut = page.locator(".live-map").getByRole("button", { name: "Zoom out" });
  for (let i = 0; i < 3; i++) { await zoomOut.click(); await settle(page); } // to tiles it hasn't got
  server.up();
  expect(await blip()).toBeGreaterThan(0);
  expect(await blip()).toBe(0); // all is well again
});

// 45 km from the download, and in the same zoom-8 tile: only the widest tiles it stored reach here.
const FAR: Position = [START[0] + 0.5, START[1]];

/** A download at START, no signal, and the hiker at FAR, recording. */
async function recordFar(page: Page, context: BrowserContext): Promise<{ up: () => void }> {
  await stubOnline(page);
  const server = await tileServer(page);
  await downloadTrail(page);
  await seed(page, START);
  await page.evaluate(() => sessionStorage.setItem("noSignal", "1"));
  await startGps(context, page, FAR);
  await page.goto("/record");
  await page.getByRole("button", { name: "Start recording" }).click();
  return server;
}

test("far from the only stored map, the record map draws its widest tiles without waiting for the next steps", async ({ page, context }) => {
  const server = await recordFar(page, context);
  await walk(context, page, [FAR, [FAR[0] + 0.00002, FAR[1]]], { speedMps: 1 }); // three positions
  await page.clock.resume(); // time goes on, with no new position
  await expect.poll(() => pixelIs(page, recordMap(page), 0.3, 0.3, "--map-water")).toBe(true);
  // Its detail comes with the signal.
  server.up();
  await signalBack(page);
  await expect.poll(() => pixelIs(page, recordMap(page), 0.3, 0.3, "--map-land")).toBe(true);
});

test("a finished hike far from the only stored map still draws", async ({ page, context }) => {
  await recordFar(page, context);
  await walk(context, page, [FAR, [FAR[0] + 0.0005, FAR[1]]], { speedMps: 3 });
  await page.getByRole("button", { name: "Finish" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Finish" }).click();
  await expect(page.getByRole("heading", { name: "Hike summary" })).toBeVisible();
  await page.clock.resume();
  await expect.poll(() => pixelIs(page, recordMap(page), 0.3, 0.3, "--map-water")).toBe(true);
});

test("the record map's words stay on the map and clear of its buttons on a narrow phone with large text", async ({ page, context }) => {
  await page.addInitScript(() => sessionStorage.setItem("noSignal", "1"));
  await stubOnline(page);
  await tileServer(page);
  await startGps(context, page, START);
  await page.goto("/record");
  await page.getByRole("button", { name: "Start recording" }).click();
  await page.setViewportSize({ width: 320, height: 640 });
  await page.addStyleTag({ content: "html { font-size: 200% }" });
  await settle(page);
  await expect(recordWords(page)).toContainText("The map needs a connection.");
  const { words, zoom, own, map } = await page.locator(".live-map").evaluate((node) => {
    const box = (r: DOMRect | undefined) => ({ left: r?.left ?? 0, right: r?.right ?? 0 });
    const range = document.createRange();
    range.selectNodeContents(node.querySelector(".map-status") as Element);
    return {
      words: box(range.getBoundingClientRect()),
      zoom: box(node.querySelector(".maplibregl-ctrl-zoom-in")?.getBoundingClientRect()),
      own: box(node.querySelector(".map-controls .btn")?.getBoundingClientRect()),
      map: box(node.getBoundingClientRect()),
    };
  });
  expect(words.left).toBeGreaterThanOrEqual(own.right);
  expect(words.right).toBeLessThanOrEqual(zoom.left);
  expect(words.right).toBeLessThanOrEqual(map.right);
});

test("the record map says it needs a connection though the phone's database never answers", async ({ page, context }) => {
  await stubOnline(page);
  await tileServer(page);
  await holdDatabase(page);
  await downloadTrail(page);
  await page.evaluate(() => { sessionStorage.setItem("noSignal", "1"); sessionStorage.setItem("holdDatabase", "1"); });
  await startGps(context, page, START);
  await page.goto("/record");
  await page.getByRole("button", { name: "Start recording" }).click();
  await settle(page);
  await expect(recordWords(page)).toContainText("The map needs a connection.");
});

test("the record map looks for a stored map once per place, not after every frame", async ({ page, context }) => {
  await page.addInitScript(() => {
    sessionStorage.setItem("noSignal", "1");
    const getAll = IDBObjectStore.prototype.getAll;
    Object.assign(window, { reads: 0 });
    IDBObjectStore.prototype.getAll = function (...args) {
      if (this.name === "downloads") (window as unknown as { reads: number }).reads++;
      return getAll.apply(this, args);
    };
  });
  await stubOnline(page);
  await tileServer(page);
  await startGps(context, page, START);
  await page.goto("/record");
  await page.getByRole("button", { name: "Start recording" }).click();
  await settle(page);
  await expect(recordWords(page)).toContainText("The map needs a connection.");
  const reads = () => page.evaluate(() => (window as unknown as { reads: number }).reads);
  const before = await reads();
  expect(before).toBeGreaterThan(0);
  await walk(context, page, [START, [START[0] + 0.0003, START[1]]], { speedMps: 2 });
  expect(await reads()).toBe(before);
  await expect(recordWords(page)).toContainText("The map needs a connection.");
  // An hour on, in the next zoom-8 tile: one more look. (A jump with no time for it would be dropped as a GPS glitch.)
  await page.clock.fastForward(3_600_000);
  await context.setGeolocation({ longitude: START[0] - 0.2, latitude: START[1], accuracy: 5 });
  await settle(page);
  expect(await reads()).toBe(before + 1);
});

test("a trail map whose file failed before signal went draws when signal returns", async ({ page }) => {
  await stubOnline(page);
  const server = await tileServer(page);
  await page.goto(trailUrl);
  await trailMap(page).scrollIntoViewIfNeeded();
  await expect(flyButton(page)).toBeVisible(); // the map has settled, with nothing from the tile server
  await signalLost(page);
  server.up();
  await signalBack(page);
  await expect.poll(() => pixelIs(page, trailMap(page), 0.1, 0.5, "--map-land")).toBe(true);
});

test("a trail map far from the only stored map draws its widest tiles", async ({ page }) => {
  await stubOnline(page);
  await tileServer(page);
  await page.goto(trailUrl);
  await trailMap(page).scrollIntoViewIfNeeded();
  await expect(page.locator(".trail-map canvas")).toBeVisible();
  const [lon, lat] = await trailMiddle(page);
  await seed(page, [lon - 0.5, lat]); // in the same zoom-8 tile
  await page.evaluate(() => sessionStorage.setItem("noSignal", "1"));
  await page.reload();
  await trailMap(page).scrollIntoViewIfNeeded();
  await expect.poll(() => pixelIs(page, trailMap(page), 0.1, 0.5, "--map-water")).toBe(true);
});

/**
 * Waits until the map is done: the page has every answer, failures included, and has drawn two frames since; then it
 * looks the same twice, with nothing asked for in between.
 */
async function still(page: Page, canvas: Locator, server: Awaited<ReturnType<typeof tileServer>>): Promise<void> {
  let before: { asked: number; picture: Buffer } | undefined;
  await expect.poll(async () => {
    const asked = server.asked();
    if (server.open() > 0) return false;
    await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
    const picture = await canvas.screenshot();
    const same = server.open() === 0 && server.asked() === asked && before?.asked === asked && before.picture.equals(picture);
    before = { asked, picture };
    return same;
  }).toBe(true);
}

for (const [what, map] of [["record", ".live-map"], ["trail", ".trail-map"]] as const) {
  test(`signal returning too weak for tiles takes nothing off the ${what} map`, async ({ page, context }) => {
    await stubOnline(page);
    const server = await tileServer(page);
    server.up();
    const canvas = page.locator(`${map} .map-canvas`);
    // Around the middle, wherever the trail or the dot isn't.
    const land = async () => {
      for (const [x, y] of [[0.45, 0.4], [0.55, 0.6], [0.45, 0.6], [0.55, 0.4]] as const) if (await pixelIs(page, canvas, x, y, "--map-land")) return true;
      return false;
    };
    if (what === "record") {
      await startGps(context, page, START);
      await page.goto("/record");
      await page.getByRole("button", { name: "Start recording" }).click();
      await recordMapIs(page, 0.45, 0.4, "--map-land");
      await page.clock.resume();
    } else {
      await page.goto(trailUrl);
      await canvas.scrollIntoViewIfNeeded();
    }
    /** Does something that has the map ask for tiles it won't get, and waits until it's done with them. Returns which were refused. */
    const refusedAfter = async (act: () => Promise<void>) => {
      await still(page, canvas, server); // so what's refused from here on is because of `act`
      const before = server.refused.length;
      await act();
      await expect.poll(() => server.refused.length).toBeGreaterThan(before);
      await still(page, canvas, server);
      return server.refused.slice(before);
    };
    const zoom = (way: "in" | "out") => page.locator(map).getByRole("button", { name: `Zoom ${way}` }).click();
    await expect.poll(land).toBe(true);
    await still(page, canvas, server);
    server.weak();
    const missed = await refusedAfter(() => zoom("out")); // what was there still covers the middle
    expect(await land()).toBe(true);
    const again = await refusedAfter(async () => { await signalLost(page); await signalBack(page); });
    expect(missed).toEqual(expect.arrayContaining(again)); // the retry: only what was refused before
    expect(await land()).toBe(true);
    await refusedAfter(() => zoom("out"));
    expect(await land()).toBe(true);
    for (let i = 0; i < 2; i++) {
      await zoom("in"); // back to tiles it may still have, so nothing need be asked for
      await still(page, canvas, server);
    }
    expect(await land()).toBe(true);
    // Good signal brings the rest.
    for (let i = 0; i < 2; i++) {
      await zoom("out");
      await still(page, canvas, server);
    }
    await refusedAfter(() => zoom("out"));
    expect(await pixelIs(page, canvas, 0.02, 0.6, "--map-land")).toBe(false);
    server.up();
    await signalLost(page);
    await signalBack(page);
    await expect.poll(() => pixelIs(page, canvas, 0.02, 0.6, "--map-land")).toBe(true);
  });
}
