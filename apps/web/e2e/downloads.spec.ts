// Downloads through the real service worker, database and caches: looked after by the app itself, then from the trail
// page. The first tests bundle the downloader and run it in a page of their own, to look at the upkeep alone.
import { createServer, request as httpRequest } from "node:http";
import type { AddressInfo } from "node:net";
import { fileURLToPath } from "node:url";
import AxeBuilder from "@axe-core/playwright";
import { type BrowserContext, expect, type Page, test } from "@playwright/test";
import { build } from "esbuild";
import type * as Downloader from "../lib/downloads/downloader";
import { newEmail, signInByEmail } from "./auth";
import { FIXTURE_SLUG } from "./fixtures";
import { startGps } from "./gps";
import { pixelIs } from "./map-file";
import { serveMap } from "./map-fixture";
import { release } from "./release";

const OSM_ID = Number(FIXTURE_SLUG.split("-").at(-1));
type WithDownloader = { downloader: typeof Downloader };
let code: string;

test.beforeAll(async () => {
  const entry = fileURLToPath(new URL("../lib/downloads/downloader.ts", import.meta.url));
  const out = await build({ entryPoints: [entry], bundle: true, write: false, format: "iife", globalName: "downloader", define: { "process.env.NEXT_PUBLIC_TILES_URL": "undefined" } });
  code = out.outputFiles[0]?.text ?? "";
});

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
  const { requests: asked } = await serveMap(context);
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
  await serveMap(context);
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
  await serveMap(context);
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
  expect(await listKept(page)).toBe(false);
});

test("deleting the account clears the downloads on this phone", async ({ page, context }) => {
  await serveMap(context);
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

// ---------- The trail page ----------

const trailUrl = `/trails/${FIXTURE_SLUG}`;
const TODAY = new RegExp(`Saved ${new Intl.DateTimeFormat("en-AU", { day: "numeric", month: "long" }).format(new Date())}`);
const READY = /^Works offline, \d+(\.\d)? MB$/;
const box = (page: Page) => page.locator(".fact-actions .dl");
/** What the box says, one line each. The status line for screen readers and the hidden percentage aren't on show. */
const words = (page: Page) => box(page).locator(".status-line");
const button = (page: Page, name: string) => box(page).getByRole("button", { name, exact: true });
const status = (page: Page) => box(page).getByRole("status");
const note = (page: Page) => page.getByRole("note").filter({ hasText: /Saved \d/ });
const trailMap = (page: Page) => page.locator(".trail-map .map-canvas");
const heading = (page: Page) => page.getByRole("heading", { level: 1, name: "Hermitage Foreshore Walk" });

const violations = async (page: Page) => (await new AxeBuilder({ page }).include(".trail").withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"]).analyze()).violations;

/** Opens the trail page and downloads it with its own button. */
async function downloadHere(page: Page, url = trailUrl): Promise<void> {
  await page.goto(url);
  await button(page, "Download").click();
  await expect(words(page)).toHaveText(READY, { timeout: 20_000 });
}

/** The harbour is on the map's left edge. Its colour there means the stored map has been drawn, not just the route. */
async function expectMapDrawn(page: Page): Promise<void> {
  await trailMap(page).scrollIntoViewIfNeeded();
  await expect.poll(() => pixelIs(page, trailMap(page), 0.04, 0.5, "--map-water"), { timeout: 15_000 }).toBe(true);
  await expect(page.locator(".trail-map .map-status")).toHaveCount(0);
}

/** Loads `url` with no signal. Right after going offline Chrome sometimes cancels the navigation itself, so until it lands. */
async function openOffline(page: Page, context: BrowserContext, url: string): Promise<void> {
  await context.setOffline(true);
  await expect(async () => {
    await page.evaluate((href) => location.assign(href), url).catch(() => {});
    await expect(page.locator("html[data-saved-at]")).toBeAttached({ timeout: 2000 });
  }).toPass({ timeout: 15_000 });
}

/** The app behind a server of our own: Playwright can't answer the request Chrome makes ahead of the service worker. */
async function appBehind(baseURL = ""): Promise<{ origin: string; trail: (now: "listed" | "gone" | { at: string }) => void; close: () => void }> {
  let now: "listed" | "gone" | { at: string } = "listed";
  const server = createServer(async (req, res) => {
    const path = new URL(req.url ?? "/", baseURL).pathname;
    const slug = /^(?:\/v1)?\/trails\/([^/]+)$/.exec(path)?.[1];
    const moved = typeof now === "object" ? now.at : undefined;
    if (now !== "listed" && slug === FIXTURE_SLUG) return void res.writeHead(404).end("not found");
    if (now !== "listed" && (path === "/trails.geojson" || (moved && slug === moved))) {
      const headers = req.headers.rsc ? { rsc: "1" } : undefined;
      const up = await fetch(new URL((req.url ?? "/").replace(moved ?? "", (s) => (s ? FIXTURE_SLUG : s)), baseURL), { headers });
      let body = await up.text();
      if (moved) body = body.replaceAll(FIXTURE_SLUG, moved);
      else {
        const list = JSON.parse(body) as { features: { properties: { slug: string } }[] };
        body = JSON.stringify({ ...list, features: list.features.filter((f) => f.properties.slug !== FIXTURE_SLUG) });
      }
      return void res.writeHead(up.status, { "Content-Type": up.headers.get("content-type") ?? "" }).end(body);
    }
    req.pipe(httpRequest(new URL(req.url ?? "/", baseURL), { method: req.method, headers: req.headers }, (up) => {
      res.writeHead(up.statusCode ?? 502, up.headers);
      up.pipe(res);
    }));
  });
  await new Promise<void>((done) => server.listen(0, "localhost", done));
  return {
    origin: `http://localhost:${(server.address() as AddressInfo).port}`,
    trail: (is) => { now = is; },
    close: () => { server.closeAllConnections(); server.close(); },
  };
}

test("a downloaded trail opens, shows its map and can be recorded in flight mode", async ({ page, context }) => {
  const map = await serveMap(context);
  const { start } = (await (await page.request.get(`/v1/trails/${FIXTURE_SLUG}`)).json()) as { start: [number, number] };
  await startGps(context, page, start);
  await downloadHere(page);
  const asked = map.requests.length;

  await context.setOffline(true);
  await page.reload();
  await expect(heading(page)).toBeVisible();
  await expect(note(page)).toHaveText(/^You're offline\. Saved /);
  await expect(note(page)).toHaveText(TODAY);
  await expect(words(page)).toHaveText(READY);
  await expectMapDrawn(page);
  await expect(page.getByText("The map needs a connection")).toHaveCount(0);

  await page.getByRole("link", { name: "Start this trail" }).click();
  await expect(page.getByRole("heading", { name: "Record", exact: true })).toBeVisible();
  await expect(page.getByText("Hermitage Foreshore Walk")).toBeVisible();
  await page.getByRole("button", { name: "Start recording" }).click();
  await expect(page.getByRole("button", { name: "Pause", exact: true })).toBeVisible();
  await expect(page.locator(".live-map canvas")).toBeVisible();
  await expect(page.getByText("The map needs a connection")).toHaveCount(0);
  expect(map.requests.length).toBe(asked); // no tile was asked of the network
});

test("it still opens after a new release", async ({ page, context }) => {
  const map = await serveMap(context);
  await downloadHere(page);
  await release(page, context);
  await context.route("**/_next/static/**", (route) => route.fulfill({ status: 404 })); // nor has the server the old files
  const asked = map.requests.length;

  await openOffline(page, context, trailUrl);
  await expect(heading(page)).toBeVisible();
  await expect(note(page)).toHaveText(/^You're offline\. Saved /);
  await expect(words(page)).toHaveText(READY);
  await expectMapDrawn(page);
  expect(map.requests.length).toBe(asked);
});

test("signal lost partway", async ({ page, context }) => {
  const map = await serveMap(context);
  await page.goto(trailUrl);
  await expect(page.locator(".trail-map .map-modes")).toBeVisible(); // the page's own map has all it wants
  const from = map.requests.length;
  // Two versions, two headers and eight of the sixteen tiles.
  map.set({ failAfter: 12 });
  await button(page, "Download").click();
  await expect(words(page)).toHaveText("Paused. Carries on when you have signal");
  await expect(box(page)).not.toContainText("Works offline");
  expect(map.requests.length - from).toBe(12);

  map.set({});
  await context.setOffline(false);
  await expect(words(page)).toHaveText(READY, { timeout: 20_000 });
  const tiles = map.requests.slice(from).filter((r) => !/bytes=0-/.test(r)); // each file's version and index start at 0
  expect(tiles).toHaveLength(16);
  expect(new Set(tiles).size).toBe(16);
});

test("a removed trail opens from its download", async ({ page, context, baseURL }) => {
  await serveMap(context);
  const app = await appBehind(baseURL);
  try {
    await downloadHere(page, app.origin + trailUrl);
    app.trail("gone");
    await page.goto(app.origin + trailUrl);
    await expect(heading(page)).toBeVisible();
    await expect(note(page)).toHaveText(/^No longer listed on Trailaroo\. Saved /);
    await expect(note(page)).toHaveText(TODAY);
    await expect(words(page)).toHaveText(READY);
    // The same with no signal.
    await openOffline(page, context, app.origin + trailUrl);
    await expect(note(page)).toHaveText(/^No longer listed on Trailaroo\. Saved /);
    // And listed again: its live page opens, and the mark goes.
    await context.setOffline(false);
    app.trail("listed");
    await page.goto(app.origin + trailUrl);
    await expect(heading(page)).toBeVisible();
    await expect(note(page)).toHaveCount(0);
    await expect.poll(async () => (await listed(page))[0]?.unlisted).toBeUndefined();
  } finally {
    app.close();
  }
});

test("a page that isn't found, when the trail list can't be read, isn't called removed", async ({ page, context, baseURL }) => {
  await serveMap(context);
  const app = await appBehind(baseURL);
  try {
    await downloadHere(page, app.origin + trailUrl);
    app.trail("gone");
    let asked = 0;
    await context.route("**/trails.geojson?*", (route) => { asked++; return route.fulfill({ status: 503 }); });
    await page.goto(app.origin + trailUrl);
    await expect.poll(() => asked).toBeGreaterThan(0);
    await expect(note(page)).toHaveText(/^Saved /);
    await expect(page.getByText("No longer listed")).toHaveCount(0);
    await expect(words(page)).toHaveText(READY);
  } finally {
    app.close();
  }
});

test("a renamed trail moves to its new address", async ({ page, context, baseURL }) => {
  await serveMap(context);
  const app = await appBehind(baseURL);
  const moved = FIXTURE_SLUG.replace("walk", "path");
  try {
    await downloadHere(page, app.origin + trailUrl);
    await page.addInitScript(() => {
      new MutationObserver(() => { if (document.body?.textContent?.includes("No longer listed")) sessionStorage.setItem("called-gone", "1"); }).observe(document, { childList: true, subtree: true, characterData: true });
    });
    app.trail({ at: moved });
    await page.goto(app.origin + trailUrl);
    await expect(page).toHaveURL(`${app.origin}/trails/${moved}`, { timeout: 15_000 });
    await expect(heading(page)).toBeVisible();
    await expect(note(page)).toHaveCount(0);
    await expect(words(page)).toHaveText(READY);
    expect(await listed(page)).toMatchObject([{ osmId: OSM_ID, slug: moved, state: "ready" }]);
    expect(await page.evaluate(() => sessionStorage.getItem("called-gone"))).toBeNull();
  } finally {
    app.close();
  }
});

test("a download from before a rename is moved when the new address is opened", async ({ page, context, baseURL }) => {
  await serveMap(context);
  const app = await appBehind(baseURL);
  const moved = FIXTURE_SLUG.replace("walk", "path");
  try {
    await downloadHere(page, app.origin + trailUrl);
    app.trail({ at: moved });
    await page.goto(`${app.origin}/trails/${moved}`);
    await expect(words(page)).toHaveText(READY); // never offered again as if it weren't here
    await expect.poll(() => listed(page)).toMatchObject([{ osmId: OSM_ID, slug: moved, state: "ready" }]);
  } finally {
    app.close();
  }
});

test("expired alerts stay hidden in a downloaded trail offline", async ({ page, context }) => {
  await serveMap(context);
  await page.clock.install();
  await downloadHere(page);
  const safety = page.getByRole("region", { name: "Safety today", exact: true });
  const alert = safety.getByText("Track works near Hermitage Foreshore");
  await context.setOffline(true);
  await page.reload();
  // Still current: shown, with its source and how old it is.
  await expect(alert).toBeVisible();
  await expect(safety).toContainText("NSW NPWS");
  await expect(safety).toContainText(/You're offline\. Last checked .+ ago\./);

  await page.clock.fastForward("11:00"); // the stand-in's one alert ends 10 minutes after it's fetched
  await page.reload();
  await expect(note(page)).toHaveText(/^You're offline\. Saved /);
  await expect(safety).toContainText(/You're offline\. Last checked .+ ago\./);
  await expect(alert).toHaveCount(0);
});

test("a private window has no Download button", async ({ page, context }) => {
  await serveMap(context);
  await page.addInitScript(() => { delete (Navigator.prototype as { serviceWorker?: unknown }).serviceWorker; });
  await signInByEmail(page, newEmail("private"));
  await page.goto(trailUrl);
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByRole("dialog", { name: "Saved to Favourites" })).toBeVisible();
  await page.getByRole("dialog").getByRole("button", { name: "Done" }).click();
  await expect(page.getByRole("button", { name: "Saved", exact: true })).toBeVisible();
  await expect(box(page)).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Download", exact: true })).toHaveCount(0);
});

test("the map says to download only where that can be done", async ({ page, context, isMobile }) => {
  await context.route("https://tiles.trailaroo.com/**", (route) => route.abort("internetdisconnected"));
  const says = page.locator(".trail-map .map-status");
  await page.addInitScript(() => Object.defineProperty(navigator, "onLine", { get: () => false }));
  await page.goto(trailUrl);
  await expect(says).toHaveText("The map needs a connection. Download the trail to use its map offline.");
  await page.goto("/explore");
  if (isMobile) await page.getByRole("button", { name: "Map" }).click();
  await expect(page.locator(".map-status").first()).toHaveText("The map needs a connection.");
  await page.addInitScript(() => { delete (Navigator.prototype as { serviceWorker?: unknown }).serviceWorker; });
  await page.goto(trailUrl);
  await expect(says).toHaveText("The map needs a connection.");
});

test("a download is announced when it starts and when it ends, and focus stays with it", async ({ page, context }) => {
  await serveMap(context);
  await page.goto(trailUrl);
  await expect(button(page, "Download")).toBeVisible();
  await page.evaluate(() => {
    const said: string[] = [];
    Object.assign(window, { said });
    const region = document.querySelector(".fact-actions .dl [role=status]");
    if (region) new MutationObserver(() => said.push(region.textContent ?? "")).observe(region, { childList: true, subtree: true, characterData: true });
  });
  await button(page, "Download").focus();
  await page.keyboard.press("Enter");
  await expect(status(page)).toBeFocused();
  await expect(words(page)).toHaveText(READY, { timeout: 20_000 });
  await expect(status(page)).toBeFocused();
  expect(await page.evaluate(() => (window as unknown as { said: string[] }).said)).toEqual(["Waiting to download", "Downloading", "Works offline"]);
});

test("the Download button doesn't move the page as it appears", async ({ page, context }) => {
  await serveMap(context);
  const top = async () => (await page.getByRole("button", { name: "Save", exact: true }).boundingBox())?.y;
  // The page as the server sends it, before any of its code has run.
  let hold = true;
  await context.route("**/_next/static/chunks/*.js", (route) => (hold ? route.abort() : route.continue()));
  await page.goto(trailUrl);
  await expect(box(page)).toBeAttached();
  const before = await top();
  await expect(button(page, "Download")).toHaveCount(0);
  hold = false;
  await page.reload();
  await expect(button(page, "Download")).toBeVisible();
  expect(await top()).toBe(before);
});

test("a newer map is offered with signal only, and the old one works meanwhile", async ({ page, context }) => {
  const map = await serveMap(context);
  await downloadHere(page);
  await change(page, "make it old");
  map.set({ etag: '"v2"' });
  await page.reload();
  await expect(words(page)).toHaveText("Works offline. Newer map available:");
  await context.setOffline(true);
  await expect(words(page)).toHaveText("Works offline");
  await expect(button(page, "Update")).toHaveCount(0);
  await context.setOffline(false);

  map.set({ failAfter: 6 });
  await button(page, "Update").click();
  await expect(status(page)).toBeFocused();
  await expect(words(page)).toHaveText(["Works offline", "Paused. Carries on when you have signal"]);
  map.set({});
  await context.setOffline(false);
  await expect(words(page)).toHaveText([READY], { timeout: 20_000 }); // a list, so it waits while there are still two lines
  expect(await listed(page)).toMatchObject([{ state: "ready" }]);
});

test("Try again carries on, with focus on its words", async ({ page, context }) => {
  await serveMap(context);
  await context.route(`**/v1/trails/${FIXTURE_SLUG}`, (route) => route.fulfill({ status: 404 }));
  await page.goto(trailUrl);
  await button(page, "Download").click();
  await expect(words(page)).toHaveText(["Download didn't finish."]);
  await context.unroute(`**/v1/trails/${FIXTURE_SLUG}`);
  await button(page, "Try again").click();
  await expect(status(page)).toBeFocused();
  await expect(words(page)).toHaveText([READY], { timeout: 20_000 });
});

/** Every state the button can be in, as the quick list has it; what's on show, and the button if there's one. */
const STATES: { name: string; entry?: object; percent?: number; lines: string[]; offers?: string; offline?: { lines: string[]; offers?: string } }[] = [
  { name: "not downloaded", lines: [], offers: "Download" },
  { name: "waiting", entry: { state: "waiting" }, lines: ["Waiting to download"] },
  { name: "downloading", entry: { state: "downloading" }, percent: 40, lines: ["Downloading, 40%"] },
  { name: "paused", entry: { state: "paused" }, lines: ["Paused. Carries on when you have signal"] },
  { name: "failed", entry: { state: "failed" }, lines: ["Download didn't finish."], offers: "Try again" },
  { name: "no room", entry: { state: "no-room" }, lines: ["Not enough room on this phone"], offers: "Download" },
  { name: "ready", entry: { state: "ready", bytes: 6_400_000 }, lines: ["Works offline, 6.4 MB"] },
  { name: "newer map", entry: { state: "newer-map", bytes: 6_400_000 }, lines: ["Works offline. Newer map available:"], offers: "Update", offline: { lines: ["Works offline"] } },
  { name: "updating", entry: { state: "updating", bytes: 6_400_000 }, percent: 40, lines: ["Works offline", "Updating, 40%"] },
  { name: "update with no room", entry: { state: "newer-map", stopped: "no-room", bytes: 6_400_000 }, lines: ["Works offline. Newer map available:", "Not enough room on this phone"], offers: "Update", offline: { lines: ["Works offline"] } },
  { name: "update that failed", entry: { state: "newer-map", stopped: "failed", bytes: 6_400_000 }, lines: ["Works offline. Newer map available:", "Download didn't finish."], offers: "Update" },
  { name: "update paused", entry: { state: "newer-map", stopped: "paused", bytes: 6_400_000 }, lines: ["Works offline. Newer map available:", "Paused. Carries on when you have signal"], offers: "Update", offline: { lines: ["Works offline", "Paused. Carries on when you have signal"] } },
  { name: "pieces missing", entry: { state: "broken" }, lines: ["Needs downloading again"], offers: "Download" },
  { name: "repair with no room", entry: { state: "broken", stopped: "no-room" }, lines: ["Needs downloading again", "Not enough room on this phone"], offers: "Download" },
  { name: "pieces missing, no longer listed", entry: { state: "broken", unlisted: true }, lines: ["Parts of this download are missing, and the trail is no longer listed, so it can't be downloaded again."] },
];

for (const { name, entry, percent, lines, offers, offline } of STATES) {
  test(`the button when ${name}: its words, and accessible`, async ({ page, context }) => {
    await serveMap(context);
    await page.goto(trailUrl);
    await expect(button(page, "Download")).toBeVisible();
    // The app has had its look at the downloads: there are none, so it won't look again and put the list right.
    await page.waitForLoadState();
    await page.evaluate(() => new Promise((done) => requestIdleCallback(done)));
    // The list alone: nothing is on the phone, so the app has no reason to look and put it right.
    await page.evaluate(({ entry, percent, slug, osmId }) => {
      if (!entry) return;
      localStorage.setItem("ta-downloads", JSON.stringify({ all: [{ osmId, slug, ...entry }], progress: percent && { osmId, percent } }));
      window.dispatchEvent(new Event("trailaroo:downloads"));
    }, { entry, percent, slug: FIXTURE_SLUG, osmId: OSM_ID });
    const check = async (lines: string[], offers?: string) => {
      await expect(words(page)).toHaveText(lines);
      await expect(box(page).getByRole("button")).toHaveCount(offers ? 1 : 0);
      if (offers) await expect(button(page, offers)).toBeVisible();
      // What the status line says isn't there a second time for screen readers.
      const said = (await status(page).textContent()) ?? "";
      expect(said).not.toMatch(/\d/);
      const read = await words(page).evaluateAll((all) => all.filter((n) => !n.closest("[aria-hidden=true]")).map((n) => n.textContent ?? ""));
      if (said) expect(read.some((r) => r.includes(said) || said.includes(r))).toBe(false);
      else expect(read).toEqual(lines);
      expect(await violations(page)).toEqual([]);
    };
    await check(lines, offers);
    if (!offline) return;
    await context.setOffline(true);
    await check(offline.lines, offline.offers);
  });
}

test.describe("in a browser on an iPhone", () => {
  test.use({ userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.5 Mobile/15E148 Safari/604.1" });

  test("the guide comes before the first download, which can still go ahead", async ({ page, context }) => {
    const map = await serveMap(context);
    await page.goto(trailUrl);
    await expect(page.locator(".trail-map .map-modes")).toBeVisible(); // the page's own map has all it wants
    const asked = map.requests.length;
    await button(page, "Download").click();
    const guide = page.getByRole("dialog");
    await expect(guide).toContainText("To use this offline, add Trailaroo to your Home Screen, open it there and download this trail.");
    expect(await violations(page)).toEqual([]);
    // Closed without choosing: nothing is downloaded, and focus is back where it was.
    await guide.getByRole("button", { name: "Close" }).click();
    await expect(guide).toBeHidden();
    await expect(button(page, "Download")).toBeFocused();
    expect(await listed(page)).toEqual([]);
    expect(map.requests.length).toBe(asked);

    await button(page, "Download").click();
    await guide.getByRole("button", { name: "Download in Safari anyway" }).click();
    await expect(guide).toBeHidden();
    await expect(status(page)).toBeFocused();
    await expect(words(page)).toHaveText(READY, { timeout: 20_000 });
  });
});
