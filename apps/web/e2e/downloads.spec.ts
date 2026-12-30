// Downloads looked after by the app itself, through the real service worker, database and caches. The downloader is
// bundled and run in the page to make the first download, because nothing on screen calls it yet.
import { fileURLToPath } from "node:url";
import { type BrowserContext, expect, type Page, type Route, test } from "@playwright/test";
import { build } from "esbuild";
import { z } from "zod";
import type * as Downloader from "../lib/downloads/downloader";
import { newEmail, signInByEmail } from "./auth";
import { FIXTURE_SLUG } from "./fixtures";
import { landArchive } from "./map-file";

const OSM_ID = Number(FIXTURE_SLUG.split("-").at(-1));
/** The trail list as far as a test changes it; everything else in it is passed on. */
const listSchema = z.looseObject({ features: z.array(z.looseObject({ properties: z.looseObject({ slug: z.string() }) })) });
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

/** Whether any cache has the copy of the trail list that was asked for afresh. */
const listKept = (page: Page) => page.evaluate(async () => (await Promise.all((await caches.keys()).map(async (name) => (await caches.open(name)).keys()))).flat().some((r) => r.url.includes("/trails.geojson?at=")));

/** Changes the phone's database behind the app's back: takes one tile away, or makes the copy (and its page) older. */
const change = async (page: Page, what: "lose a tile" | "make it old") => {
  const at = Date.now() - 25 * 60 * 60 * 1000;
  if (what === "make it old") {
    await page.evaluate(async ({ url, at }) => {
      const pages = await caches.open("offline-pages-v1");
      const html = await (await pages.match(url))?.text();
      await pages.put(url, new Response(html, { headers: { "Content-Type": "text/html; charset=utf-8", "X-Saved-At": String(at) } }));
    }, { url: `/trails/${FIXTURE_SLUG}`, at });
  }
  await page.evaluate(
    ({ what, at }) =>
      new Promise<void>((done, fail) => {
        const open = indexedDB.open("trailaroo-offline");
        open.onerror = () => fail(open.error);
        open.onsuccess = () => {
          const tx = open.result.transaction(["downloads", "tiles"], "readwrite");
          const rows = tx.objectStore("downloads").getAll();
          rows.onsuccess = () => {
            const [row] = rows.result;
            if (what === "lose a tile") tx.objectStore("tiles").delete(row.active.tiles[0]);
            else tx.objectStore("downloads").put({ ...row, active: { ...row.active, at } });
          };
          tx.oncomplete = () => { open.result.close(); done(); };
        };
      }),
    { what, at },
  );
};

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

test("a download found broken with no signal is repaired when it comes back, with the page still open", async ({ page, context }) => {
  await tileServer(context);
  await page.goto("/privacy");
  await download(page);
  await change(page, "lose a tile");
  await context.setOffline(true);
  // Right after going offline Chrome sometimes cancels the navigation itself, so try until it lands.
  await expect(async () => {
    await page.evaluate(() => location.assign("/saved")).catch(() => {});
    await expect(page.getByRole("heading", { level: 1, name: "Saved" })).toBeVisible({ timeout: 2000 });
  }).toPass({ timeout: 15_000 });
  await expect.poll(async () => (await listed(page))[0]?.state).toBe("broken");
  await context.setOffline(false);
  await expect.poll(async () => (await listed(page))[0]?.state).toBe("ready");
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
    const list = listSchema.parse(await (await route.fetch()).json());
    await route.fulfill({ json: { ...list, features: list.features.filter((f) => f.properties.slug !== FIXTURE_SLUG) } });
  });
  await page.reload();
  await expect.poll(() => listed(page)).toMatchObject([{ state: "ready", unlisted: true }]);
  expect(await stored(page)).toEqual(had);
  expect(await listKept(page)).toBe(false);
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

test("deleting the account clears them too when it's answered only after the app was opened again", async ({ page, context }) => {
  await tileServer(context);
  await signInByEmail(page, newEmail("downloads-late"));
  await download(page);
  await page.clock.install();
  const noAnswer = (route: Route) => (route.request().method() === "DELETE" ? route.abort() : route.fallback());
  await context.route("**/v1/me", noAnswer);
  const asked = page.waitForEvent("requestfailed", (r) => r.method() === "DELETE");
  await page.getByRole("button", { name: /Delete account/ }).click();
  await page.getByRole("dialog", { name: "Delete your account?" }).getByRole("button", { name: "Delete my account" }).click();
  await asked;
  await page.clock.fastForward(8000);
  await expect(page.getByRole("dialog").getByRole("alert")).toBeVisible(); // no answer yet
  expect((await stored(page)).downloads).toBe(1);
  await context.unroute("**/v1/me", noAnswer);
  await page.reload();
  await expect.poll(() => stored(page)).toEqual({ downloads: 0, tiles: 0 });
  expect(await listed(page)).toEqual([]);
  await expect.poll(() => page.evaluate(() => localStorage.getItem("ta-downloads-clear"))).toBeNull();
});

test("nothing for downloads is loaded or made when there are none", async ({ page }) => {
  await page.goto("/privacy");
  await page.evaluate(() => new Promise((done) => requestIdleCallback(done)));
  await page.waitForLoadState("networkidle");
  expect(await page.evaluate(async () => (await indexedDB.databases()).map((d) => d.name))).not.toContain("trailaroo-offline");
});
