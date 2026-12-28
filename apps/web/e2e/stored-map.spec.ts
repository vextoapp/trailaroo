// Maps with tiles on the phone, on weak signal and with none. Tile requests are routed here and the phone's database
// is written from the page, so nothing depends on the real tile server. "No signal" is navigator.onLine stubbed false.
import { expect, type Page, test } from "@playwright/test";
import { tilesAround } from "../../../packages/core/src/tile-cover";
import { FIXTURE_SLUG } from "./fixtures";
import { startGps } from "./gps";

test.use({ serviceWorkers: "block" }); // so every tile request reaches the route

type Position = [number, number];
const TILES = "https://tiles.trailaroo.com/**";
const START: Position = [149.1244, -35.3082]; // Parliament House: in the region, away from the fixture trail
const trailUrl = `/trails/${FIXTURE_SLUG}`;
const trailMap = (page: Page) => page.locator(".trail-map .map-canvas");
const recordMap = (page: Page) => page.locator(".live-map .map-canvas");
const flyButton = (page: Page) => page.getByRole("button", { name: "3D flyover", exact: true });
const offlineMessage = (page: Page) => page.getByText("The map needs a connection.");

/** A vector tile that is one square polygon over the whole tile, in the layer `name` (five letters). */
const squareTile = (name: "water" | "earth") => [26, 32, 10, 5, ...Buffer.from(name), 18, 18, 24, 3, 34, 14, 9, 0, 0, 26, 128, 64, 0, 0, 128, 64, 255, 63, 0, 15, 40, 128, 32, 120, 2];
/** What the phone holds is water, and what the tile server sends is land, so the two can be told apart. */
const STORED_TILE = squareTile("water");

/** A whole PMTiles map file in a few hundred bytes: the same land tile at every zoom from 0 to 14. */
function landArchive(): Buffer {
  const varint = (n: number): number[] => (n < 128 ? [n] : [(n % 128) | 128, ...varint(Math.floor(n / 128))]);
  const tile = squareTile("earth");
  // One entry, standing for every tile: count, first tile id, run length, byte length, offset + 1.
  const directory = [1, 0, ...varint((4 ** 15 - 1) / 3), tile.length, 1];
  const header = Buffer.alloc(127);
  header.write("PMTiles");
  header[7] = 3;
  const at = [127, directory.length, 0, 0, 0, 0, 127 + directory.length, tile.length];
  for (const [i, n] of at.entries()) header.writeBigUInt64LE(BigInt(n), 8 + i * 8);
  header.set([1, 1, 1, 1, 0, 14], 96); // clustered, no compression, vector tiles, zoom 0 to 14
  for (const [i, deg] of [140, -40, 155, -28].entries()) header.writeInt32LE(deg * 1e7, 102 + i * 4);
  return Buffer.concat([header, Buffer.from(directory), Buffer.from(tile)]);
}

/** A tile server that fails every request until `up` is called, then serves the basemap. */
async function tileServer(page: Page): Promise<{ up: () => void }> {
  const archive = landArchive();
  let working = false;
  await page.route(TILES, (route) => {
    const [, from, to] = /bytes=(\d+)-(\d+)/.exec(route.request().headers().range ?? "") ?? [];
    if (!working || !route.request().url().endsWith("basemap.pmtiles")) return route.abort();
    return route.fulfill({ status: 206, body: archive.subarray(Number(from), Number(to) + 1), headers: { "access-control-allow-origin": "*" } });
  });
  return { up: () => { working = true; } };
}

/** A tile server that never answers: weak signal. */
const hang = (page: Page) => page.route(TILES, () => {});

/** Lets the test say whether the browser has a connection; it starts from `sessionStorage.noSignal`. */
const stubOnline = (page: Page) =>
  page.addInitScript(() => {
    let online = !sessionStorage.getItem("noSignal");
    Object.defineProperty(navigator, "onLine", { get: () => online });
    Object.assign(window, { signalBack: () => { online = true; window.dispatchEvent(new Event("online")); } });
  });
const signalBack = (page: Page) => page.evaluate(() => (window as unknown as { signalBack(): void }).signalBack());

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
    const open = indexedDB.open("trailaroo-offline");
    open.onsuccess = () => {
      const store = open.result.transaction("downloads", "readwrite").objectStore("downloads");
      const hold = () => { if (!(window as unknown as { release?: boolean }).release) store.count().onsuccess = hold; };
      hold();
    };
  });
}
const releaseDatabase = (page: Page) => page.evaluate(() => Object.assign(window, { release: true }));

/** The middle of the fixture trail's map, once the page has it. */
async function trailMiddle(page: Page): Promise<Position> {
  const { lines } = (await (await page.request.get(`/v1/trails/${FIXTURE_SLUG}`)).json()) as { lines: Position[][] };
  const points = lines.flat();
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
  await page.waitForTimeout(300); // the map's code has loaded and is waiting on the database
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
  await page.waitForTimeout(300); // the map's code has loaded and is waiting on the database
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
