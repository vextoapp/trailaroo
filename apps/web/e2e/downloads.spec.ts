// Downloads looked after by the app itself, through the real service worker, database and caches. The downloader is
// bundled and run in the page to make the first download, because nothing on screen calls it yet.
import { fileURLToPath } from "node:url";
import { type BrowserContext, expect, type Page, test } from "@playwright/test";
import { build } from "esbuild";
import type * as Downloader from "../lib/downloads/downloader";
import { newEmail, signInByEmail } from "./auth";
import { FIXTURE_SLUG } from "./fixtures";
import { landArchive } from "./map-file";

const OSM_ID = Number(FIXTURE_SLUG.split("-").at(-1));
type WithDownloader = { downloader: typeof Downloader };
let code: string;

test.beforeAll(async () => {
  const entry = fileURLToPath(new URL("../lib/downloads/downloader.ts", import.meta.url));
  const out = await build({ entryPoints: [entry], bundle: true, write: false, format: "iife", globalName: "downloader", define: { "process.env.NEXT_PUBLIC_TILES_URL": "undefined" } });
  code = out.outputFiles[0]?.text ?? "";
});

/** The tile server: one map file for both, always the same version. Returns the requests made so far. */
async function tileServer(context: BrowserContext): Promise<string[]> {
  const archive = landArchive();
  const asked: string[] = [];
  await context.route("https://tiles.trailaroo.com/**", (route) => {
    const url = route.request().url();
    asked.push(url);
    const [, from, to] = /bytes=(\d+)-(\d+)/.exec(route.request().headers().range ?? "") ?? [];
    if (!url.endsWith(".pmtiles")) return route.fulfill({ status: 404 });
    return route.fulfill({ status: 206, body: archive.subarray(Number(from), Number(to) + 1), headers: { "access-control-allow-origin": "*", "access-control-expose-headers": "ETag", etag: '"v1"' } });
  });
  return asked;
}

/** Downloads the fixture trail on whatever page this is. */
async function download(page: Page): Promise<void> {
  await page.evaluate(() => navigator.serviceWorker.ready);
  await page.waitForFunction(() => !!navigator.serviceWorker.controller);
  await page.addScriptTag({ content: code });
  await page.evaluate((slug) => (window as unknown as WithDownloader).downloader.downloads.add(slug), FIXTURE_SLUG);
  expect(await listed(page)).toMatchObject([{ osmId: OSM_ID, state: "ready" }]);
}

const listed = (page: Page): Promise<{ state: string; unlisted?: boolean }[]> => page.evaluate(() => JSON.parse(localStorage.getItem("ta-downloads") ?? "{}").all ?? []);

/** Changes the phone's database behind the app's back: takes one tile away, or makes the copy older. */
const change = (page: Page, what: "lose a tile" | "make it old") =>
  page.evaluate(
    (what) =>
      new Promise<void>((done, fail) => {
        const open = indexedDB.open("trailaroo-offline");
        open.onerror = () => fail(open.error);
        open.onsuccess = () => {
          const tx = open.result.transaction(["downloads", "tiles"], "readwrite");
          const rows = tx.objectStore("downloads").getAll();
          rows.onsuccess = () => {
            const [row] = rows.result;
            if (what === "lose a tile") tx.objectStore("tiles").delete(row.active.tiles[0]);
            else tx.objectStore("downloads").put({ ...row, active: { ...row.active, at: Date.now() - 25 * 60 * 60 * 1000 } });
          };
          tx.oncomplete = () => { open.result.close(); done(); };
        };
      }),
    what,
  );

const stored = (page: Page) =>
  page.evaluate(
    () =>
      new Promise<{ downloads: number; tiles: number }>((done) => {
        const open = indexedDB.open("trailaroo-offline");
        open.onsuccess = () => {
          const tx = open.result.transaction(["downloads", "tiles"]);
          const [downloads, tiles] = [tx.objectStore("downloads").count(), tx.objectStore("tiles").count()];
          tx.oncomplete = () => { open.result.close(); done({ downloads: downloads.result, tiles: tiles.result }); };
        };
      }),
  );

test("a download that lost a piece loses its mark when the app opens, or gets the piece back", async ({ page, context }) => {
  const asked = await tileServer(context);
  await page.goto("/privacy");
  await download(page);
  const { tiles } = await stored(page);

  await change(page, "lose a tile");
  await page.evaluate(() => localStorage.setItem("ta-downloads-auto", "off"));
  await page.reload();
  await expect.poll(async () => (await listed(page))[0]?.state).toBe("broken");

  await page.evaluate(() => localStorage.setItem("ta-downloads-auto", "on"));
  const before = asked.length;
  await page.reload();
  await expect.poll(async () => (await listed(page))[0]?.state).toBe("ready");
  expect((await stored(page)).tiles).toBe(tiles);
  expect(asked.length - before).toBeLessThan(6); // the map file's version, its index and one tile
});

test("a trail that's no longer in the live list keeps its download, marked as unlisted", async ({ page, context }) => {
  await tileServer(context);
  await page.goto("/privacy");
  await download(page);
  const had = await stored(page);
  await change(page, "make it old");
  // The service worker still has its own copy of the list, with the trail in it.
  await context.route(`**/v1/trails/${FIXTURE_SLUG}`, (route) => route.fulfill({ status: 404 }));
  await context.route("**/trails.geojson?*", async (route) => {
    const list = await (await route.fetch()).json();
    list.features = list.features.filter((f: { properties: { slug: string } }) => f.properties.slug !== FIXTURE_SLUG);
    await route.fulfill({ json: list });
  });
  await page.reload();
  await expect.poll(() => listed(page)).toMatchObject([{ state: "ready", unlisted: true }]);
  expect(await stored(page)).toEqual(had);
});

test("deleting the account clears the downloads on this phone", async ({ page, context }) => {
  await tileServer(context);
  await signInByEmail(page, newEmail("downloads"));
  await download(page);
  await page.getByRole("button", { name: /Delete account/ }).click();
  await page.getByRole("dialog", { name: "Delete your account?" }).getByRole("button", { name: "Delete my account" }).click();
  await expect(page.getByRole("status").filter({ hasText: "account is deleted" })).toBeVisible();
  await expect.poll(() => stored(page)).toEqual({ downloads: 0, tiles: 0 });
  expect(await listed(page)).toEqual([]);
});

test("nothing for downloads is loaded or made when there are none", async ({ page }) => {
  await page.goto("/privacy");
  await page.evaluate(() => new Promise((done) => requestIdleCallback(done)));
  await page.waitForLoadState("networkidle");
  expect(await page.evaluate(async () => (await indexedDB.databases()).map((d) => d.name))).not.toContain("trailaroo-offline");
});
