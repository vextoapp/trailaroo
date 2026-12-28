// A trail page kept on the phone, through the real service worker. The page-keeping code is bundled and run in the
// page, because nothing in the app calls it yet; the release that replaces the app's files is a rewritten sw.js.
import { createServer, request as httpRequest } from "node:http";
import type { AddressInfo } from "node:net";
import { fileURLToPath } from "node:url";
import { type BrowserContext, expect, type Page, test } from "@playwright/test";
import { build } from "esbuild";
import type * as PagePack from "../lib/downloads/page-pack";
import { FIXTURE_SLUG } from "./fixtures";

type WithPack = { pack: typeof PagePack };
const trailUrl = `/trails/${FIXTURE_SLUG}`;
let packCode: string;

test.beforeAll(async () => {
  const entry = fileURLToPath(new URL("../lib/downloads/page-pack.ts", import.meta.url));
  const out = await build({ entryPoints: [entry], bundle: true, write: false, format: "iife", globalName: "pack" });
  packCode = out.outputFiles[0]?.text ?? "";
});

/** Opens a page the service worker controls, with the page-keeping code on it. */
async function start(page: Page, origin = ""): Promise<void> {
  await page.goto(`${origin}/explore`);
  await page.evaluate(() => navigator.serviceWorker.ready);
  await page.waitForFunction(() => !!navigator.serviceWorker.controller);
  await page.addScriptTag({ content: packCode });
}

/** Keeps the fixture trail's page and its app files, under `as`. */
const keep = (page: Page, as = FIXTURE_SLUG) =>
  page.evaluate(async ({ slug, as }) => {
    const { pack } = window as unknown as WithPack;
    const html = await pack.fetchPage(slug, new AbortController().signal);
    const files = await pack.keepAppFiles(html);
    await pack.putPage(as, html, 1_767_000_000_000);
    return files;
  }, { slug: FIXTURE_SLUG, as });

/** Leaves only what downloads and the installed app keep: no visited copies, and nothing in the browser's own cache. */
async function emptyOtherCaches(page: Page, context: BrowserContext): Promise<void> {
  await page.evaluate(async () => { for (const name of await caches.keys()) if (!/-precache-|^offline-/.test(name)) await caches.delete(name); });
  await (await context.newCDPSession(page)).send("Network.clearBrowserCache");
}

/** A new release: its service worker lists none of today's app files, so the ones in the precache are cleared away. */
async function release(page: Page, context: BrowserContext): Promise<void> {
  // Under its own address: Playwright can't answer for the script of a worker that updates itself.
  await context.route("**/serwist/sw.js?release=next", async (route) => {
    const res = await route.fetch();
    const text = await res.text();
    const next = text.replace(/\{[^{}]*"?url"?:\s*"\/_next\/static\/[^{}]*\},?/g, "");
    expect(next.length).toBeLessThan(text.length);
    await route.fulfill({ response: res, body: next });
  });
  await page.evaluate(() => navigator.serviceWorker.register("/serwist/sw.js?release=next", { scope: "/" }));
  await expect.poll(() => page.evaluate(async () => {
    const name = (await caches.keys()).find((n) => n.includes("-precache-")) ?? "";
    return (await (await caches.open(name)).keys()).filter((r) => r.url.includes("/_next/static/")).length;
  })).toBe(0);
  await emptyOtherCaches(page, context);
}

const goOffline = async (page: Page, context: BrowserContext, url: string) => {
  await context.setOffline(true);
  // Right after going offline Chrome sometimes cancels the navigation itself, so try until it lands.
  await expect(async () => {
    await page.evaluate((href) => location.assign(href), url).catch(() => {});
    await expect(page.locator("html[data-saved-at]")).toBeAttached({ timeout: 2000 });
  }).toPass({ timeout: 15_000 });
};

test("a kept trail page opens and works with no signal after a release has replaced the app's files", async ({ page, context }) => {
  await start(page);
  const files = await keep(page);
  expect(files.urls.filter((u) => u.endsWith(".js")).length).toBeGreaterThan(50);
  expect(files.urls.filter((u) => u.endsWith(".woff2")).length).toBeGreaterThan(0);
  // The page went into the download's own cache and no other.
  expect(await page.evaluate(async (path) => {
    const found: string[] = [];
    for (const name of await caches.keys()) if (await (await caches.open(name)).match(path)) found.push(name);
    return found;
  }, trailUrl)).toEqual(["offline-pages-v1"]);
  await release(page, context);

  const failed: string[] = [];
  page.on("requestfailed", (r) => { if (r.url().includes("/_next/static/")) failed.push(r.url()); });
  await goOffline(page, context, `${trailUrl}?from=a-friend#getting-there`);
  await expect(page.locator("html")).toHaveAttribute("data-saved-at", "1767000000000");
  await expect(page.locator("html[data-unlisted]")).toHaveCount(0);
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
  // Code that loads later comes from the kept files too: the map's, and a sheet's.
  await page.locator(".trail-map").scrollIntoViewIfNeeded();
  await expect(page.locator(".trail-map .map-canvas")).toBeAttached();
  await page.getByRole("link", { name: "Suggest an edit" }).first().click();
  await expect(page.getByRole("dialog")).toBeVisible();
  expect(await page.evaluate(() => [...document.fonts].filter((f) => f.status === "loaded").length)).toBeGreaterThan(0);
  expect(failed).toEqual([]);
});

test("a page from another release is refused and leaves nothing behind", async ({ page, context }) => {
  await start(page);
  await release(page, context);
  expect(await keep(page).then(() => "kept", (e: Error) => e.message)).toContain("ReleaseMismatch");
  expect(await page.evaluate(async () => (await caches.keys()).filter((n) => n.startsWith("offline-")))).toEqual([]);
});

test("following a link to a kept trail with no signal opens the kept page", async ({ page, context }) => {
  await start(page);
  const link = page.locator(".pcard .title-link").last(); // far down the list, so not prefetched
  const slug = (await link.getAttribute("href"))?.split("/").at(-1) ?? "";
  await keep(page, slug);
  await context.setOffline(true);
  await link.click();
  await expect(page.locator("html[data-saved-at]")).toBeAttached();
  await expect(page).toHaveURL(new RegExp(`/trails/${slug}$`));
});

test("with signal, the live page opens, and a kept trail that's gone from the server says so", async ({ page }) => {
  await start(page);
  await keep(page);
  await keep(page, "gone-1");
  await page.goto(trailUrl);
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
  await expect(page.locator("html[data-saved-at]")).toHaveCount(0);
  const res = await page.goto("/trails/gone-1");
  expect(res?.status()).toBe(200);
  await expect(page.locator("html[data-saved-at][data-unlisted]")).toBeAttached();
  expect((await page.goto("/trails/gone-2"))?.status()).toBe(404);
});

test("on weak signal, a kept trail page opens after 5 seconds without an answer", async ({ page, baseURL }) => {
  // The app through a server that can go quiet: Playwright can't hold back the request Chrome makes ahead of the service worker.
  let quiet = false;
  let asked = 0;
  const proxy = createServer((req, res) => {
    if (quiet && req.url === trailUrl) return void asked++;
    req.pipe(httpRequest(new URL(req.url ?? "/", baseURL), { method: req.method, headers: req.headers }, (up) => {
      res.writeHead(up.statusCode ?? 502, up.headers);
      up.pipe(res);
    }));
  });
  await new Promise<void>((done) => proxy.listen(0, "localhost", done));
  try {
    const origin = `http://localhost:${(proxy.address() as AddressInfo).port}`;
    await start(page, origin);
    await keep(page);
    quiet = true;
    const before = Date.now();
    await page.goto(origin + trailUrl);
    await expect(page.locator("html[data-saved-at]")).toBeAttached();
    expect(Date.now() - before).toBeGreaterThan(4900);
    expect(asked).toBe(1); // the request made ahead is the one waited for
  } finally {
    proxy.closeAllConnections();
    proxy.close();
  }
});

const TILES = "https://tiles.trailaroo.com";

const PIXEL = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64");
/** Whether the page can show the picture at `url`. */
const shown = (page: Page, url: string) => page.evaluate((src) => new Promise<boolean>((done) => Object.assign(new Image(), { src, onload: () => done(true), onerror: () => done(false) })), url);

test("a kept photo loads with no signal", async ({ page, context }) => {
  const photo = `${TILES}/photos/kept.png`;
  await context.route(photo, (route) => route.fulfill({ body: PIXEL, contentType: "image/png", headers: { "access-control-allow-origin": "*" } }));
  await start(page);
  expect((await page.evaluate((url) => (window as unknown as WithPack).pack.keepPhotos([url]), photo)).urls).toEqual([photo]);
  await context.unroute(photo);
  await emptyOtherCaches(page, context);
  await context.setOffline(true);
  expect(await shown(page, photo)).toBe(true);
  expect(await shown(page, `${TILES}/photos/other.png`)).toBe(false);
});

test("a photo that was just on show can still be kept", async ({ page }) => {
  // A real server: Playwright's own answers skip the browser's cache. Like the photo host it allows CORS only when asked
  // (and doesn't say its answers differ), and its photos never expire.
  const asked: string[] = [];
  const host = createServer((req, res) => {
    asked.push(req.headers.origin ? "with CORS" : "without");
    res.writeHead(200, { "Content-Type": "image/png", "Cache-Control": "public, max-age=31536000, immutable", ...(req.headers.origin && { "Access-Control-Allow-Origin": "*" }) });
    res.end(PIXEL);
  });
  await new Promise<void>((done) => host.listen(0, "localhost", done));
  try {
    const photo = `http://localhost:${(host.address() as AddressInfo).port}/photo.png`;
    await start(page);
    expect(await shown(page, photo)).toBe(true);
    expect(asked).toEqual(["without"]);
    expect((await page.evaluate((url) => (window as unknown as WithPack).pack.keepPhotos([url]), photo)).urls).toEqual([photo]);
    expect(asked).toEqual(["without", "with CORS"]);
  } finally {
    host.closeAllConnections();
    host.close();
  }
});

test("map tiles always come from the network, though they share the photos' host", async ({ page, context }) => {
  const map = `${TILES}/act/basemap.pmtiles`;
  await context.route(map, (route) => route.fulfill({ body: "live", headers: { "access-control-allow-origin": "*" } }));
  await start(page);
  expect(await page.evaluate(async (url) => {
    await (await caches.open("offline-map-v1")).put(url, new Response("kept"));
    return (await fetch(url)).text();
  }, map)).toBe("live");
});

test("a kept map file is shown at once and replaced for next time", async ({ page }) => {
  await start(page);
  const load = () => page.evaluate(async () => (await fetch("/map/sprites/light.json")).text());
  await page.evaluate(async () => { await (await caches.open("offline-map-v1")).put("/map/sprites/light.json", new Response("old")); });
  expect(await load()).toBe("old");
  await expect.poll(load).toContain("{");
});
