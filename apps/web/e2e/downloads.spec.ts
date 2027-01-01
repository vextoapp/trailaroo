// Downloads through the real service worker, database and caches: looked after by the app itself, then from the trail
// page. The first tests bundle the downloader and run it in a page of their own, to look at the upkeep alone.
import { readFileSync } from "node:fs";
import { createServer, request as httpRequest } from "node:http";
import type { AddressInfo } from "node:net";
import { fileURLToPath } from "node:url";
import AxeBuilder from "@axe-core/playwright";
import { type BrowserContext, expect, type Locator, type Page, type Request, type Route, test } from "@playwright/test";
import { build } from "esbuild";
import { z } from "zod";
import type * as Downloader from "../lib/downloads/downloader";
import { newEmail, signInByEmail } from "./auth";
import { ACT_SLUG, FIXTURE_SLUG } from "./fixtures";
import { startGps, walk } from "./gps";
import { pixelIs } from "./map-file";
import { serveMap } from "./map-fixture";
import { emptyOtherCaches, release, twoReleases } from "./release";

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
    await page.evaluate(async (at) => {
      const pages = await caches.open("offline-pages-v1");
      for (const url of await pages.keys()) {
        const html = await (await pages.match(url))?.text();
        await pages.put(url, new Response(html, { headers: { "Content-Type": "text/html; charset=utf-8", "X-Saved-At": String(at) } }));
      }
    }, at);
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
            else for (const each of rows.result) tx.objectStore("downloads").put({ ...each, active: { ...each.active, at } });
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
    const list = listSchema.parse(await (await route.fetch()).json());
    await route.fulfill({ json: { ...list, features: list.features.filter((f) => f.properties.slug !== FIXTURE_SLUG) } });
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

test("deleting the account clears them too when it's answered only after the app was opened again", async ({ page, context }) => {
  await serveMap(context);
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

// ---------- The trail page ----------

const trailUrl = `/trails/${FIXTURE_SLUG}`;
const TODAY = new RegExp(`Saved ${new Intl.DateTimeFormat("en-AU", { day: "numeric", month: "long" }).format(new Date())}`);
const READY = /^Works offline, \d+(\.\d)?\sMB$/;
const box = (page: Page) => page.locator(".fact-actions > .dl");
/** What the box says, one line each. The status line for screen readers and the hidden percentage aren't on show. */
const words = (page: Page) => box(page).locator(".status-line");
const button = (page: Page, name: string) => box(page).getByRole("button", { name, exact: true });
const status = (page: Page) => box(page).getByRole("status");
const note = (page: Page) => page.getByRole("note").filter({ hasText: /Saved \d/ });
const trailMap = (page: Page) => page.locator(".trail-map .map-canvas");
const heading = (page: Page) => page.getByRole("heading", { level: 1, name: "Hermitage Foreshore Walk" });

const violationsIn = async (page: Page, part: string) => (await new AxeBuilder({ page }).include(part).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"]).analyze()).violations;
const violations = (page: Page) => violationsIn(page, ".trail");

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

/** Under load Chrome can tell a new page it has signal for some seconds yet, though nothing gets through: waits until it doesn't. */
const knowsOffline = (page: Page, context: BrowserContext) =>
  expect(async () => {
    await context.setOffline(true);
    expect(await page.evaluate(() => navigator.onLine)).toBe(false);
  }).toPass({ timeout: 15_000 });

/** Loads `url` with no signal. Right after going offline Chrome sometimes cancels the navigation itself, so until it lands. */
async function openOffline(page: Page, context: BrowserContext, url: string): Promise<void> {
  await context.setOffline(true);
  await page.evaluate(() => Object.assign(window, { leaving: true })); // the page left may be a kept one too
  await expect(async () => {
    await page.evaluate((href) => location.assign(href), url).catch(() => {});
    await page.waitForFunction(() => !("leaving" in window) && document.documentElement.dataset.savedAt !== undefined, undefined, { timeout: 2000 });
  }).toPass({ timeout: 15_000 });
  await knowsOffline(page, context);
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
        const list = listSchema.parse(JSON.parse(body));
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
  await atTheTrail(page, context);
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
  // The harbour, west of the start: the stored map, not just the dot and the route.
  await expect.poll(async () => { await page.clock.runFor(1000); return pixelIs(page, page.locator(".live-map .map-canvas"), 0.04, 0.5, "--map-water"); }, { timeout: 15_000 }).toBe(true);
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

/** When in a release's landing the download is asked for. The new version of the app can't install before `installs()`. */
type Landing = { page: Page; app: Awaited<ReturnType<typeof twoReleases>>; installs: () => void };
const LANDINGS: Record<string, (landing: Landing) => Promise<void>> = {
  "before the new version takes over": async ({ page, app, installs }) => {
    app.next();
    await page.goto(`${app.origin}/trails/${ACT_SLUG}`);
    await button(page, "Download").click();
    await expect(words(page)).toHaveText("Paused. Carries on when you have signal");
    installs();
  },
  "in the moment after it takes over": async ({ page, app, installs }) => {
    app.next();
    await page.goto(`${app.origin}/trails/${ACT_SLUG}`);
    await expect(button(page, "Download")).toBeVisible();
    await page.evaluate(() => navigator.serviceWorker.addEventListener("controllerchange", () => {
      Object.assign(window, { stateThen: navigator.serviceWorker.controller?.state });
      document.querySelector<HTMLElement>(".fact-actions > .dl button")?.click();
    }));
    installs();
    await expect.poll(() => page.evaluate(() => (window as { stateThen?: string }).stateThen)).toBe("activating");
  },
  "just before the release": async ({ page, app, installs }) => {
    await page.goto(`${app.origin}/trails/${ACT_SLUG}`);
    const details = app.hold(new RegExp(`^/v1/trails/${ACT_SLUG}$`));
    await button(page, "Download").click();
    await details.asked;
    app.next();
    installs();
    // It can't take over while the old one is still answering a request, so it's ready and waiting when this one is let go.
    await expect.poll(() => page.evaluate(async () => {
      const app = await navigator.serviceWorker.getRegistration();
      if (!app?.waiting) await app?.update();
      return app?.waiting?.state;
    })).toBe("installed");
    details.go(); // the page it asks for next is the new release's
    // It takes over at once, or once the browser stops the idle old one: half a minute later, but never under Playwright.
    await expect(words(page)).toHaveText(/^(Paused|Works offline)/, { timeout: 20_000 });
    // The app looks after its downloads too, so another try can start right after this one. The browser stops the old one
    // only when it's idle, and one stopped in the middle of a request starts again: so between tries, until it's gone.
    await expect(async () => {
      const { waits, busy } = await page.evaluate(async () => {
        const { held = [], pending = [] } = await navigator.locks.query();
        return { waits: Boolean((await navigator.serviceWorker.getRegistration())?.waiting), busy: [...held, ...pending].some(({ name }) => name === "trailaroo-downloads") };
      });
      if (waits && !busy) {
        const browser = await page.context().newCDPSession(page);
        await browser.send("ServiceWorker.enable");
        await browser.send("ServiceWorker.stopAllWorkers");
        await browser.detach();
      }
      expect(waits).toBe(false);
    }).toPass({ timeout: 20_000 });
  },
};
for (const [when, land] of Object.entries(LANDINGS)) {
  test(`a download asked for ${when} finishes by itself, and one from before works with no signal`, async ({ page, context, baseURL }) => {
    const map = await serveMap(context);
    const app = await twoReleases(baseURL);
    try {
      await atTheTrail(page, context);
      await downloadHere(page, app.origin + trailUrl);
      const install = app.hold(/\/_buildManifest\.js$/);
      await land({ page, app, installs: install.go });
      await expect(words(page)).toHaveText(READY, { timeout: 20_000 });
      const asked = map.requests.length;

      // The trail kept before the release: its page and map, then the new release's record screen.
      await emptyOtherCaches(page, context);
      await openOffline(page, context, app.origin + trailUrl);
      await expect(heading(page)).toBeVisible();
      await expect(words(page)).toHaveText(READY);
      await expectMapDrawn(page);
      await page.getByRole("link", { name: "Start this trail" }).click();
      await expect(page.getByRole("heading", { name: "Record", exact: true })).toBeVisible();
      await expect(page.getByText(NAME)).toBeVisible();
      await page.getByRole("button", { name: "Start recording" }).click();
      await expect(page.getByRole("button", { name: "Pause", exact: true })).toBeVisible();
      await expect.poll(async () => { await page.clock.runFor(1000); return pixelIs(page, page.locator(".live-map .map-canvas"), 0.04, 0.5, "--map-water"); }, { timeout: 15_000 }).toBe(true);
      expect(map.requests.length).toBe(asked);
    } finally {
      app.close();
    }
  });
}

test("signal lost partway", async ({ page, context }) => {
  const map = await serveMap(context);
  await page.goto(trailUrl);
  await expect(page.locator(".trail-map .map-modes")).toBeVisible({ timeout: 15_000 }); // the page's own map has all it wants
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
    await expect(note(page).locator('[translate="no"]')).toHaveText("Trailaroo");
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
    await expect.poll(async () => (await listed(page))[0]?.unlisted, { timeout: 15_000 }).toBeUndefined();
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

test("a kept page whose trail was moved before its note loaded still goes to the new address", async ({ page, context, baseURL }) => {
  await serveMap(context);
  const app = await appBehind(baseURL);
  const moved = FIXTURE_SLUG.replace("walk", "path");
  try {
    await downloadHere(page, app.origin + trailUrl);
    await page.evaluate(() => localStorage.setItem("ta-downloads-auto", "off")); // the lost code isn't repaired meanwhile
    const giveBack = await loseCode(page, context, "kept-note");
    const failures = codeFailures(page);
    app.trail({ at: moved });
    await page.goto(app.origin + trailUrl);
    await expect(page.locator("html[data-unlisted]")).toBeAttached();
    await failures.gaveUp(2);
    await giveBack();
    // The app's own upkeep moves the download, as `settle` in upkeep.ts does.
    await page.addScriptTag({ content: code });
    await page.evaluate(async (slug) => {
      const { downloads } = (window as unknown as WithDownloader).downloader;
      for (const row of await downloads.read()) await downloads.run({ ...row, slug }, { map: false });
    }, moved);
    expect(await listed(page)).toMatchObject([{ osmId: OSM_ID, slug: moved, state: "ready" }]);
    await expect(page).toHaveURL(app.origin + trailUrl);
    await context.setOffline(true);
    await context.setOffline(false); // the note's code is asked for again
    await expect(page).toHaveURL(`${app.origin}/trails/${moved}`, { timeout: 15_000 });
    await expect(heading(page)).toBeVisible();
    await expect(note(page)).toHaveCount(0);
  } finally {
    await context.unrouteAll({ behavior: "ignoreErrors" });
    app.close();
  }
});

test("a kept page that's been left goes nowhere when its trail's new address is found", async ({ page, context, baseURL }) => {
  await serveMap(context);
  const app = await appBehind(baseURL);
  const moved = FIXTURE_SLUG.replace("walk", "path");
  try {
    await downloadHere(page, app.origin + trailUrl);
    app.trail({ at: moved });
    const list = await hold(context, /\/trails\.geojson\?/);
    await page.goto(app.origin + trailUrl);
    await expect(note(page)).toBeVisible();
    await list.asked;
    await page.getByRole("link", { name: "Saved", exact: true }).first().click();
    await expect(page).toHaveURL(`${app.origin}/saved`);
    await list.answer();
    await expect.poll(() => listed(page), { timeout: 15_000 }).toMatchObject([{ osmId: OSM_ID, slug: moved, state: "ready" }]);
    await settle(page);
    await expect(page).toHaveURL(`${app.origin}/saved`);
  } finally {
    app.close();
  }
});

test("a kept page's note goes with it: with signal, the live page opened later doesn't say it's saved", async ({ page, context }) => {
  await serveMap(context);
  await downloadHere(page);
  await openOffline(page, context, trailUrl);
  await expect(note(page)).toHaveText(/^You're offline\. Saved /);
  const toSaved = () => page.getByRole("link", { name: "Saved", exact: true }).first().click();
  const back = () => page.locator("#recent").getByRole("link", { name: NAME }).click();
  // Still no signal: it's the kept page again, and says so.
  await toSaved();
  await back();
  await expect(note(page)).toHaveText(/^You're offline\. Saved /);
  await context.setOffline(false);
  await expect(note(page)).toHaveText(/^Saved /);
  await toSaved();
  await back();
  await expect(words(page)).toHaveText([READY]);
  await settle(page);
  await expect(note(page)).toHaveCount(0);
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
    await expect.poll(() => listed(page), { timeout: 15_000 }).toMatchObject([{ osmId: OSM_ID, slug: moved, state: "ready" }]);
  } finally {
    app.close();
  }
});

/** Records with no signal, and looks at the record map's words. */
async function expectRecordMapSays(page: Page, url: string, says: string): Promise<void> {
  await page.context().route("https://tiles.trailaroo.com/**", (route) => route.abort("internetdisconnected"));
  await page.goto(url);
  await page.getByRole("button", { name: "Start recording" }).click();
  await expect.poll(async () => { await page.clock.runFor(100); return page.locator(".live-map .map-status").allTextContents(); }, { timeout: 15_000 }).toEqual([says]);
}

test("after a rename, the map doesn't suggest downloading a trail that's here", async ({ page, context }) => {
  await startGps(context, page, [151.2652, -33.8517]);
  await context.route("https://tiles.trailaroo.com/**", (route) => route.abort("internetdisconnected"));
  await page.addInitScript(({ osmId }) => {
    localStorage.setItem("ta-downloads", JSON.stringify({ all: [{ osmId, slug: `old-name-${osmId}`, state: "ready" }] }));
    Object.defineProperty(navigator, "onLine", { get: () => false });
    // The app would find nothing on the phone and empty the list; storage it can't write keeps it.
    const set = Storage.prototype.setItem;
    Storage.prototype.setItem = function (key, value) { if (key !== "ta-downloads") set.call(this, key, value); };
  }, { osmId: OSM_ID });
  await page.goto(trailUrl);
  await expect(page.locator(".trail-map .map-status")).toHaveText("The map needs a connection.");
  await expectRecordMapSays(page, `/record?trail=${FIXTURE_SLUG}`, "The map needs a connection.");
});

for (const [what, url, wording] of [
  ["following a trail that isn't here", `/record?trail=${FIXTURE_SLUG}`, "The map needs a connection. Download the trail to use its map offline."],
  ["following none", "/record", "The map needs a connection."],
] as const) {
  test(`the record map with no signal, ${what}`, async ({ page, context }) => {
    await startGps(context, page, [151.2652, -33.8517]);
    await autoOff(page); // or the trail would be on its way
    await page.addInitScript(() => Object.defineProperty(navigator, "onLine", { get: () => false }));
    await expectRecordMapSays(page, url, wording);
  });
}

test("the record map doesn't write to the phone's storage each time it's drawn", async ({ page, context }) => {
  await startGps(context, page, [151.2652, -33.8517]);
  await autoOff(page);
  await page.addInitScript(() => {
    const set = Storage.prototype.setItem;
    Object.assign(window, { tests: 0 });
    Object.defineProperty(navigator, "onLine", { get: () => false });
    Storage.prototype.setItem = function (key, value) {
      if (key === "ta-downloads-test") (window as unknown as { tests: number }).tests++;
      set.call(this, key, value);
    };
  });
  const tests = () => page.evaluate(() => (window as unknown as { tests: number }).tests);
  await expectRecordMapSays(page, `/record?trail=${FIXTURE_SLUG}`, "The map needs a connection. Download the trail to use its map offline.");
  const before = await tests();
  await walk(context, page, [[151.2652, -33.8517], [151.2654, -33.8517]], { skipFrames: true });
  expect(await tests()).toBe(before);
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
  await expect(page.getByRole("checkbox", { name: /Favourites/ })).toBeChecked();
  await expect(page.locator("dialog .dl")).toHaveCount(0); // nor does saving say anything about one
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
    const region = document.querySelector(".fact-actions > .dl [role=status]");
    if (region) new MutationObserver(() => said.push(region.textContent ?? "")).observe(region, { childList: true, subtree: true, characterData: true });
  });
  await button(page, "Download").focus();
  await page.keyboard.press("Enter");
  await expect(status(page)).toBeFocused();
  await expect(words(page)).toHaveText(READY, { timeout: 20_000 });
  await expect(words(page)).not.toHaveAttribute("aria-hidden"); // its size is only there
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
  await expect(words(page)).toHaveText(["Works offline", "Paused. Carries on when you have signal"], { timeout: 15_000 });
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

/** The trail page once the app has had its look at the downloads: there are none, so it won't look again and put the list right. */
async function openSettled(page: Page): Promise<void> {
  await page.goto(trailUrl);
  await expect(button(page, "Download")).toBeVisible();
  await page.waitForLoadState();
  await page.evaluate(() => new Promise((done) => requestIdleCallback(done)));
}

/** Writes the quick list alone, as another tab would: nothing is on the phone. */
const setList = (page: Page, entry: object, percent?: number) =>
  page.evaluate(({ entry, percent, slug, osmId }) => {
    localStorage.setItem("ta-downloads", JSON.stringify({ all: [{ osmId, slug, ...entry }], progress: percent && { osmId, percent } }));
    window.dispatchEvent(new Event("trailaroo:downloads"));
  }, { entry, percent, slug: FIXTURE_SLUG, osmId: OSM_ID });

/** Answers for the app's own code with `status` while `on()`, for the files that contain `marker`. */
const failCode = (context: BrowserContext, marker: string, on: () => boolean) =>
  context.route("**/_next/static/chunks/*.js", async (route) => {
    const res = await route.fetch();
    return on() && (await res.text()).includes(marker) ? route.fulfill({ status: 404 }) : route.fulfill({ response: res });
  });

test("when signal takes the focused Update button away, focus goes to the words", async ({ page, context }) => {
  await serveMap(context);
  await openSettled(page);
  await setList(page, { state: "newer-map", bytes: 6_400_000 });
  await button(page, "Update").focus();
  await context.setOffline(true);
  await expect(button(page, "Update")).toHaveCount(0);
  await expect(status(page)).toBeFocused();
  await expect(status(page)).toHaveText("Works offline");
});

test("a copy found broken is read out, and focus stays", async ({ page, context }) => {
  await serveMap(context);
  await openSettled(page);
  await setList(page, { state: "newer-map", bytes: 6_400_000 });
  await button(page, "Update").focus();
  await context.setOffline(true);
  await expect(status(page)).toHaveText("Works offline");
  await setList(page, { state: "broken", bytes: 6_400_000 });
  await expect(words(page)).toHaveText(["Needs downloading again"]);
  await expect(status(page)).toHaveText("Needs downloading again");
  await expect(status(page)).toBeFocused();
  await setList(page, { state: "ready", bytes: 6_400_000 });
  await expect(status(page)).toHaveText("Works offline");
  await setList(page, { state: "broken", bytes: 6_400_000, unlisted: true });
  await expect(status(page)).toHaveText("Parts of this download are missing, and the trail is no longer listed, so it can't be downloaded again.");
});

test("when a repair starts by itself under the focused Download button, focus goes to the words", async ({ page, context }) => {
  await serveMap(context);
  await openSettled(page);
  await setList(page, { state: "broken" });
  await button(page, "Download").focus();
  await setList(page, { state: "downloading" }, 10);
  await expect(words(page)).toHaveText(["Downloading, 10%"]);
  await expect(status(page)).toBeFocused();
  await expect(status(page)).toHaveText("Downloading");
});

test("a button that goes away without focus takes none", async ({ page, context }) => {
  await serveMap(context);
  await openSettled(page);
  await setList(page, { state: "newer-map", bytes: 6_400_000 });
  await expect(button(page, "Update")).toBeVisible();
  const share = page.locator(".fact-actions").getByRole("button", { name: "Share", exact: true });
  await share.focus();
  await context.setOffline(true);
  await expect(button(page, "Update")).toHaveCount(0);
  await expect(share).toBeFocused();
});

for (const [what, entry, tap, line] of [
  ["Update", { state: "newer-map", bytes: 6_400_000 }, "Update", "Works offline. Newer map available:"],
  ["repair", { state: "broken" }, "Download", "Needs downloading again"],
] as const) {
  test(`a tapped ${what} whose code can't load says it didn't finish`, async ({ page, context }) => {
    await serveMap(context);
    await failCode(context, 'trailaroo-downloads"', () => true); // the downloader, which both need
    await openSettled(page);
    await setList(page, entry);
    await button(page, tap).click();
    await expect(words(page)).toHaveText([line, "Download didn't finish."], { timeout: 15_000 });
    await expect(status(page)).toHaveText("Download didn't finish");
    await expect(button(page, tap)).toBeVisible();
  });
}

/** Counts the page's own failed requests for code. `gaveUp(n)` waits for `n` more, and for the page to have acted on them: the loader asks twice for each file. */
function codeFailures(page: Page): { gaveUp: (n: number) => Promise<void> } {
  const failed = new Set<Request>(); // a 404 is a failed request too
  let seen = 0;
  const isCode = (url: string) => url.includes("/_next/static/chunks/") && url.endsWith(".js");
  page.on("requestfailed", (r) => { if (isCode(r.url())) failed.add(r); });
  page.on("response", (r) => { if (isCode(r.url()) && !r.ok()) failed.add(r.request()); });
  return {
    gaveUp: async (n) => {
      await expect.poll(() => failed.size - seen).toBeGreaterThanOrEqual(n);
      seen = failed.size;
      await page.evaluate(() => new Promise((done) => requestIdleCallback(done)));
    },
  };
}

test("the button comes back with signal when its code couldn't load", async ({ page, context }) => {
  await serveMap(context);
  const code = codeFailures(page);
  let broken = true;
  await failCode(context, "data-boxed", () => broken);
  await page.goto(trailUrl);
  await code.gaveUp(2);
  await expect(box(page)).toBeVisible(); // its place
  await expect(box(page).getByRole("button")).toHaveCount(0);
  await context.setOffline(true);
  await context.setOffline(false);
  await code.gaveUp(2); // refused again, and still not given up on
  await expect(box(page)).toBeVisible();
  broken = false;
  await context.setOffline(true);
  await context.setOffline(false);
  await expect(button(page, "Download")).toBeVisible();
});

test("a kept page whose note and button lost their code gets both back with signal", async ({ page, context }) => {
  await serveMap(context);
  await downloadHere(page);
  await page.evaluate(async () => {
    for (const name of await caches.keys()) {
      const cache = await caches.open(name);
      for (const req of await cache.keys()) {
        if (!req.url.endsWith(".js")) continue;
        const code = await (await cache.match(req))?.text();
        if (code?.includes("data-boxed") || code?.includes("kept-note")) await cache.delete(req);
      }
    }
  });
  const code = codeFailures(page);
  await openOffline(page, context, trailUrl);
  await expect(heading(page)).toBeVisible();
  await code.gaveUp(4);
  await expect(box(page)).toBeVisible(); // its place
  await expect(words(page)).toHaveCount(0);
  await expect(note(page)).toHaveCount(0);
  await context.setOffline(false);
  await expect(words(page)).toHaveText([READY]);
  await expect(note(page)).toHaveText(/^Saved /);
});

test("signal coming and going doesn't announce an old failure again", async ({ page, context }) => {
  await serveMap(context);
  await openSettled(page);
  await setList(page, { state: "newer-map", stopped: "no-room", bytes: 6_400_000 });
  await expect(status(page)).toHaveText("Not enough room on this phone");
  await page.evaluate(() => {
    // With signal the app would look, find nothing on the phone and empty the list; storage it can't write keeps it.
    Storage.prototype.setItem = () => {};
    const said: string[] = [];
    Object.assign(window, { said });
    const region = document.querySelector(".fact-actions > .dl [role=status]");
    if (region) new MutationObserver(() => said.push(region.textContent ?? "")).observe(region, { childList: true, subtree: true, characterData: true });
  });
  for (const offline of [true, false, true, false]) {
    await context.setOffline(offline);
    await expect(button(page, "Update")).toHaveCount(offline ? 0 : 1);
  }
  expect(await page.evaluate(() => (window as unknown as { said: string[] }).said)).toEqual([]);
});

test("Download tapped with no signal waits, then finishes by itself", async ({ page, context }) => {
  await serveMap(context);
  await openSettled(page);
  await page.evaluate(() => navigator.serviceWorker.ready);
  await context.setOffline(true);
  await button(page, "Download").click();
  await expect(words(page)).toHaveText(["Paused. Carries on when you have signal"], { timeout: 15_000 });
  await context.setOffline(false);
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
  { name: "never finished, no longer listed", entry: { state: "failed", unlisted: true }, lines: ["This trail is no longer listed, so it can't be downloaded."] },
  { name: "pieces missing, no longer listed", entry: { state: "broken", unlisted: true }, lines: ["Parts of this download are missing, and the trail is no longer listed, so it can't be downloaded again."] },
];

for (const { name, entry, percent, lines, offers, offline } of STATES) {
  test(`the button when ${name}: its words, and accessible`, async ({ page, context }) => {
    await serveMap(context);
    await openSettled(page);
    if (entry) await setList(page, entry, percent);
    const check = async (lines: string[], offers?: string) => {
      await expect(words(page)).toHaveText(lines);
      await expect(box(page).getByRole("button")).toHaveCount(offers ? 1 : 0);
      if (offers) await expect(button(page, offers)).toBeVisible();
      // What the status line says isn't there a second time for screen readers. A percentage or a size is only here, so it is.
      const said = (await status(page).textContent()) ?? "";
      expect(said).not.toMatch(/\d/);
      const read = await words(page).evaluateAll((all) => all.filter((n) => !n.closest("[aria-hidden=true]")).map((n) => (n.textContent ?? "").replace("\u00a0", " ")));
      const figures = lines.filter((l) => /\d/.test(l));
      expect(read).toEqual(expect.arrayContaining(figures));
      if (said) expect(read.some((r) => !figures.includes(r) && (r.includes(said) || said.includes(r)))).toBe(false);
      else expect(read).toEqual(lines);
      expect(await violations(page)).toEqual([]);
    };
    await check(lines, offers);
    if (!offline) return;
    await context.setOffline(true);
    await check(offline.lines, offline.offers);
  });
}

// ---------- Saving ----------

const sheet = (page: Page) => page.getByRole("dialog", { name: /^(Saved to|Removed from|Saved:|Save) / });
const sheetBox = (page: Page) => sheet(page).locator(".dl");
const sheetWords = (page: Page) => sheetBox(page).locator(".status-line");
const favourites = (page: Page) => sheet(page).getByRole("checkbox", { name: /Favourites/ });
const sheetViolations = (page: Page) => violationsIn(page, "dialog[open]");
const savedOnServer = async (page: Page) => z.array(z.string()).parse(await (await page.request.get("/v1/me/saved")).json());

/** Signs in and opens the trail page, with the app settled and in charge of its own pages. */
async function openSignedIn(page: Page, tag: string): Promise<void> {
  await signInByEmail(page, newEmail(tag));
  await page.evaluate(() => navigator.serviceWorker.ready);
  await openSettled(page);
  await page.waitForFunction(() => !!navigator.serviceWorker.controller);
}
const save = (page: Page) => page.getByRole("button", { name: "Save", exact: true }).click();

/** Keeps the map's next requests waiting until the returned function is called. */
async function holdMap(page: Page, context: BrowserContext): Promise<() => void> {
  await expect(page.locator(".trail-map .map-modes")).toBeVisible({ timeout: 15_000 }); // the page's own map has all it wants
  let go = () => {};
  const held = new Promise<void>((done) => { go = done; });
  await context.route("https://tiles.trailaroo.com/**", async (route) => { await held; await route.fallback(); });
  return go;
}

/** Takes the app's files that contain `marker` off the phone and off the server, once the app is installed. Returns what puts them back. */
async function loseCode(page: Page, context: BrowserContext, marker: string): Promise<() => Promise<void>> {
  let lost = true;
  await failCode(context, marker, () => lost);
  const move = (from: RegExp, back: boolean) =>
    page.evaluate(async ({ from, marker, back }) => {
      const aside = await caches.open("e2e-aside");
      for (const name of (await caches.keys()).filter((n) => new RegExp(from).test(n))) {
        const cache = await caches.open(name);
        for (const req of await cache.keys()) {
          const res = await cache.match(req);
          if (!res || !new URL(req.url).pathname.endsWith(".js") || !(await res.clone().text()).includes(marker)) continue;
          await (back ? await caches.open(res.headers.get("x-from") ?? "") : aside).put(req, new Response(await res.text(), { headers: { "Content-Type": "text/javascript", "x-from": name } }));
          await cache.delete(req);
        }
      }
    }, { from: from.source, marker, back });
  await move(/^(?!e2e-aside)/, false);
  return async () => {
    lost = false;
    await move(/^e2e-aside$/, true);
  };
}

/** Notes everything read out from now on, and by whom. Returns what has been. */
async function readOut(page: Page): Promise<() => Promise<string[]>> {
  await page.evaluate(() => {
    const said: string[] = [];
    Object.assign(window, { said });
    new MutationObserver((all) => {
      for (const { target } of all) {
        const el = target instanceof Element ? target : target.parentElement;
        if (el?.matches(".dl > [role=status]") && el.textContent) said.push(`${el.closest("dialog") ? "sheet" : "page"}: ${el.textContent}`);
      }
    }).observe(document.body, { childList: true, subtree: true, characterData: true });
  });
  return () => page.evaluate(() => (window as unknown as { said: string[] }).said);
}

test("saving a trail downloads it", async ({ page, context }) => {
  await serveMap(context);
  await openSignedIn(page, "save");
  const go = await holdMap(page, context);
  const said = await readOut(page);
  await save(page);
  await expect(sheet(page)).toHaveAccessibleName("Saved to Favourites");
  await expect(sheetWords(page)).toHaveText([/^Downloading, \d+%$/]);
  await expect(sheetBox(page).getByRole("button")).toHaveCount(0);
  expect(await sheetViolations(page)).toEqual([]);
  go();
  await expect(sheetWords(page)).toHaveText([READY], { timeout: 20_000 });
  expect(await listed(page)).toMatchObject([{ osmId: OSM_ID, state: "ready" }]);
  // Read out at the start and the end, never by both boxes.
  const all = await said();
  expect(all.filter((s) => s.startsWith("page"))).toEqual([]);
  expect(all.at(-1)).toBe("sheet: Works offline");
  expect(all).toContain("sheet: Downloading");
  await expect.poll(() => savedOnServer(page)).toContain(FIXTURE_SLUG);
});

test("a download that ends after the sheet is closed is read out by the page", async ({ page, context }) => {
  await serveMap(context);
  await openSignedIn(page, "closed");
  const go = await holdMap(page, context);
  await save(page);
  await expect(favourites(page)).toBeChecked();
  await sheet(page).getByRole("button", { name: "Done" }).click();
  await expect(words(page)).toHaveText([/^Downloading, \d+%$/]);
  go();
  await expect(words(page)).toHaveText([READY], { timeout: 20_000 });
  await expect(status(page)).toHaveText("Works offline");
});

test("a download that ends after the trail is unsaved is read out once, by the sheet", async ({ page, context }) => {
  await serveMap(context);
  await openSignedIn(page, "unsaved-end");
  const go = await holdMap(page, context);
  await save(page);
  await expect(sheetWords(page)).toHaveText([/^Downloading, \d+%$/]);
  await favourites(page).uncheck();
  await expect(sheetBox(page).getByRole("button", { name: "Delete download" })).toBeVisible();
  const said = await readOut(page);
  go();
  await expect(sheetWords(page)).toHaveText([/^Still on this phone/], { timeout: 20_000 });
  await expect(sheetBox(page).getByRole("status")).toHaveText("Works offline");
  expect(await said()).toEqual(["sheet: Works offline"]);
  await expect(favourites(page)).toBeFocused();
});

/** Keeps the answer from `url`, as it was when it was `asked` for, until `answer` is called. `lost`: there's none, and it fails then. */
async function hold(context: BrowserContext, url: RegExp, lost = false): Promise<{ asked: Promise<void>; answer: () => Promise<void> }> {
  let [ask, go, end] = [() => {}, () => {}, () => {}];
  const asked = new Promise<void>((done) => { ask = done; });
  const held = new Promise<void>((done) => { go = done; });
  const answered = new Promise<void>((done) => { end = done; });
  await context.route(url, async (route) => {
    const response = await route.fetch();
    ask();
    await held;
    await (lost ? route.abort() : route.fulfill({ response })).catch(() => {}); // the page may have gone
    end();
  });
  return { asked, answer: async () => { go(); await answered; } };
}
/** The saves and unsaves sent from now on. */
function saves(context: BrowserContext): string[] {
  const sent: string[] = [];
  context.on("request", (r) => {
    const { pathname } = new URL(r.url());
    // The service worker passes requests on, so each is seen twice: only the page's own count.
    if (!r.serviceWorker() && /^\/v1\/(me\/favourites|lists\/[^/]+\/items)\//.test(pathname)) sent.push(`${r.method()} ${pathname}`);
  });
  return sent;
}
/** Time enough for an answer to be acted on, or for a write to go. */
const settle = (page: Page) => page.evaluate(() => new Promise((done) => setTimeout(done, 1000)));
const heart = (page: Page) => page.getByRole("button", { name: /^(Save|Saved)$/ });
const CLOSE = {
  Done: (page: Page) => sheet(page).getByRole("button", { name: "Done" }).click(),
  "the X": (page: Page) => sheet(page).getByRole("button", { name: "Close" }).click(),
  Escape: (page: Page) => page.keyboard.press("Escape"),
};

for (const [how, close] of Object.entries(CLOSE)) {
  test(`closing the sheet with ${how} before the lists answer still saves and downloads`, async ({ page, context }) => {
    await serveMap(context);
    await openSignedIn(page, "early");
    const lists = await hold(context, /\/v1\/me\/lists\?/);
    const sent = saves(context);
    await save(page);
    await expect(sheet(page)).toHaveAccessibleName("Saved to Favourites");
    await close(page);
    await expect(sheet(page)).toHaveCount(0);
    await expect(heart(page)).toHaveText("Saved");
    await expect(heart(page)).toBeFocused();
    await expect.poll(() => savedOnServer(page)).toEqual([FIXTURE_SLUG]);
    await expect(words(page)).toHaveText([READY], { timeout: 20_000 });
    await lists.answer();
    await settle(page);
    await expect(heart(page)).toHaveText("Saved");
    expect(sent).toEqual([`PUT /v1/me/favourites/${FIXTURE_SLUG}`]);
  });

  test(`focus goes back to the Save button after ${how}`, async ({ page, context }) => {
    await serveMap(context);
    await openSignedIn(page, "focus");
    await page.evaluate(() => localStorage.setItem("ta-downloads-auto", "off"));
    await save(page);
    await expect(favourites(page)).toBeChecked();
    await close(page);
    await expect(sheet(page)).toHaveCount(0);
    await expect(heart(page)).toBeFocused();
  });
}

test("focus goes back to the button after the X on the sign-in sheet, which opens again", async ({ page, context }) => {
  await serveMap(context);
  await page.goto(trailUrl);
  const signIn = page.getByRole("dialog", { name: /Sign in/ });
  for (let i = 0; i < 2; i++) {
    await save(page);
    await signIn.getByRole("button", { name: "Close" }).click();
    await expect(signIn).toHaveCount(0);
    await expect(heart(page)).toBeFocused();
  }
});

/** The trail page, signed in, with the trail in a list of the person's own and not in Favourites. */
async function openInOtherList(page: Page): Promise<void> {
  await openSignedIn(page, "other-list");
  const headers = () => ({ "Idempotency-Key": crypto.randomUUID(), origin: new URL(page.url()).origin });
  const made = await page.request.post("/v1/lists", { headers: headers(), data: { name: "Weekend walks", visibility: "private" } });
  const { id } = z.object({ id: z.string() }).parse(await made.json());
  expect((await page.request.put(`/v1/lists/${id}/items/${FIXTURE_SLUG}`, { headers: headers() })).ok()).toBe(true);
  await page.reload();
  await expect(heart(page)).toHaveText("Saved");
}

test("closing early leaves a trail that's only in another list as it was", async ({ page, context }) => {
  await serveMap(context);
  await openInOtherList(page);
  await hold(context, /\/v1\/me\/lists\?/);
  const sent = saves(context);
  await heart(page).click();
  await CLOSE.Done(page);
  await expect(sheet(page)).toHaveCount(0);
  await settle(page);
  expect(sent).toEqual([]);
  expect(await listed(page)).toEqual([]);
});

test("closing early keeps the heart when the list of saved trails answers late", async ({ page, context }) => {
  await serveMap(context);
  await openSignedIn(page, "late-saved");
  const savedTrails = await hold(context, /\/v1\/me\/saved$/);
  await hold(context, /\/v1\/me\/lists\?/);
  await page.reload();
  await savedTrails.asked;
  await save(page);
  await CLOSE.Done(page);
  await expect(heart(page)).toHaveText("Saved");
  await savedTrails.answer();
  await settle(page);
  await expect(heart(page)).toHaveText("Saved");
});

test("closing early saves nothing once someone else is signed in", async ({ page, context }) => {
  await serveMap(context);
  await openSignedIn(page, "someone-else");
  await hold(context, /\/v1\/me\/lists\?/);
  const sent = saves(context);
  await save(page);
  await expect(sheet(page)).toBeVisible();
  await page.evaluate(() => localStorage.setItem("ta-session", "another tab's sign-in")); // lib/signed-in.ts
  await CLOSE.Done(page);
  await expect(sheet(page)).toHaveCount(0);
  await settle(page);
  expect(sent).toEqual([]);
  await expect(heart(page)).toHaveText("Save");
});

for (const how of ["answer", "fail"]) {
  test(`lists that ${how} once someone else is signed in save nothing`, async ({ page, context }) => {
    await serveMap(context);
    await openSignedIn(page, "someone-else-late");
    const lists = await hold(context, /\/v1\/me\/lists\?/, how === "fail");
    const sent = saves(context);
    await save(page);
    await lists.asked;
    await page.evaluate(() => localStorage.setItem("ta-session", "another tab's sign-in")); // lib/signed-in.ts
    await lists.answer();
    await expect(sheet(page)).toHaveCount(0);
    await expect(heart(page)).toBeFocused();
    await settle(page);
    expect(sent).toEqual([]);
    expect(await listed(page)).toEqual([]);
    await expect(heart(page)).toHaveText("Save");
  });
}

for (const what of ["ticking a list", "making a list"]) {
  test(`${what} once someone else is signed in saves nothing, and closes the sheet`, async ({ page, context }) => {
    await serveMap(context);
    await openSignedIn(page, "someone-else-ticks");
    await page.evaluate(() => localStorage.setItem("ta-downloads-auto", "off"));
    await save(page);
    await favourites(page).uncheck();
    await expect.poll(() => savedOnServer(page)).toEqual([]);
    await page.evaluate(() => localStorage.setItem("ta-downloads-auto", "on"));
    const form = page.getByRole("dialog", { name: "New list" });
    if (what === "making a list") {
      await sheet(page).getByRole("button", { name: "New list" }).click();
      await form.getByLabel("Name").fill("Weekend walks");
    }
    const sent = saves(context);
    context.on("request", (r) => { if (r.method() === "POST" && r.url().endsWith("/v1/lists")) sent.push("a list"); });
    await page.evaluate(() => localStorage.setItem("ta-session", "another tab's sign-in")); // lib/signed-in.ts
    await (what === "making a list" ? form.getByRole("button", { name: "Create" }) : favourites(page)).click();
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await expect(heart(page)).toBeFocused();
    await settle(page);
    expect(sent).toEqual([]);
    expect(await listed(page)).toEqual([]);
    await expect(heart(page)).toHaveText("Save");
  });
}

/** With the lists still to answer: makes a list, which saves the trail there. */
async function makeList(page: Page): Promise<Locator> {
  await sheet(page).getByRole("button", { name: "New list" }).click();
  const form = page.getByRole("dialog", { name: "New list" });
  await form.getByLabel("Name").fill("Weekend walks");
  await form.getByRole("button", { name: "Create" }).click();
  const made = sheet(page).getByRole("checkbox", { name: /Weekend walks/ });
  await expect(made).toBeChecked();
  return made;
}

/** What becomes of the lists: they fail, the sheet is closed before they're here, or they answer. */
const LISTS_END = {
  "the lists fail": async (_page, lists) => lists.answer(),
  "the sheet is closed": async (page) => CLOSE.Done(page),
  "the lists answer": async (page, lists) => {
    await lists.answer();
    await expect(sheet(page).getByRole("checkbox")).toHaveCount(2);
  },
} satisfies Record<string, (page: Page, lists: Awaited<ReturnType<typeof hold>>) => Promise<void>>;

test("a download can still be deleted in the Save sheet when nothing says whether the trail is saved", async ({ page, context }) => {
  await serveMap(context);
  await openSignedIn(page, "unknown");
  await context.route("**/v1/me/saved", (route) => route.abort("connectionreset"));
  await page.reload();
  const lists = await hold(context, /\/v1\/me\/lists\?/, true);
  await save(page);
  await lists.asked;
  await (await makeList(page)).uncheck(); // making it began the download
  await lists.answer();
  await expect(sheetBox(page).getByRole("button", { name: "Delete download" })).toBeVisible({ timeout: 20_000 });
  await expect(page.locator("[data-save]").first()).toHaveText("Save");
});

for (const [then, end] of Object.entries(LISTS_END)) {
  const closed = then === "the sheet is closed";
  const answered = then === "the lists answer";

  test(`a trail unticked before the lists are here stays unsaved when ${then}`, async ({ page, context }) => {
    await serveMap(context);
    await openSignedIn(page, "unticked");
    await page.evaluate(() => localStorage.setItem("ta-downloads-auto", "off"));
    const lists = await hold(context, /\/v1\/me\/lists\?/, then === "the lists fail");
    const sent = saves(context);
    await save(page);
    await lists.asked;
    const made = await makeList(page);
    const taken = page.waitForResponse((r) => r.request().method() === "DELETE" && r.url().includes("/v1/lists/") && r.ok());
    await made.uncheck();
    await expect(sheet(page)).toHaveAccessibleName(`Save ${NAME}`);
    await end(page, lists);
    await taken;
    await settle(page);
    expect(sent.map((s) => s.split(" ")[0])).toEqual(["PUT", "DELETE"]); // its own list, and nothing since
    expect(await savedOnServer(page)).toEqual([]);
    await expect(page.locator("[data-save]").first()).toHaveText("Save");
    if (closed) return;
    await expect(sheet(page)).toHaveAccessibleName(`Save ${NAME}`); // it was never in Favourites, so it isn't "Removed"
    await expect(sheet(page)).not.toContainText("Saved on this phone.");
    if (answered) await expect(favourites(page)).not.toBeChecked();
  });

  test(`a list made before the others are here leaves the trail in Favourites too when ${then}`, async ({ page, context }) => {
    await serveMap(context);
    await openSignedIn(page, "made");
    await page.evaluate(() => localStorage.setItem("ta-downloads-auto", "off"));
    const lists = await hold(context, /\/v1\/me\/lists\?/, then === "the lists fail");
    await save(page);
    await lists.asked;
    const made = await makeList(page);
    await expect(sheet(page)).toHaveAccessibleName("Saved to Favourites");
    await end(page, lists);
    const inFavourites = async () => z.array(z.looseObject({ system: z.string().nullish(), contains: z.boolean().optional() })).parse(await (await page.request.get(`/v1/me/lists?trail=${FIXTURE_SLUG}`)).json()).map((l) => l.contains);
    await expect.poll(inFavourites).toEqual([true, true]);
    await expect(page.locator("[data-save]").first()).toHaveText("Saved");
    if (closed) return;
    await expect(sheet(page)).toHaveAccessibleName("Saved to Favourites");
    await expect(made).toBeChecked();
    if (answered) await expect(favourites(page)).toBeChecked();
    else await expect(sheet(page)).toContainText("Saved on this phone.");
  });

  test(`a saved trail still says so when a list made before the others are here is unticked and ${then}`, async ({ page, context }) => {
    await serveMap(context);
    await openSignedIn(page, "saved-before");
    await save(page);
    await expect(favourites(page)).toBeChecked();
    await expect(sheetWords(page)).toHaveText([READY], { timeout: 20_000 });
    await CLOSE.Done(page);
    await page.reload(); // saved, by the list that's loaded
    await expect(heart(page)).toHaveText("Saved");
    const lists = await hold(context, /\/v1\/me\/lists\?/, then === "the lists fail");
    await heart(page).click();
    await lists.asked;
    await (await makeList(page)).uncheck();
    await expect(page.locator("[data-save]").first()).toHaveText("Saved");
    await expect(sheetWords(page)).toHaveText([READY]);
    await end(page, lists);
    await settle(page);
    await expect(page.locator("[data-save]").first()).toHaveText("Saved");
    expect(await savedOnServer(page)).toEqual([FIXTURE_SLUG]);
    if (closed) return;
    await expect(sheetWords(page)).toHaveText([READY]);
    await expect(sheetBox(page).getByRole("button", { name: "Delete download" })).toHaveCount(0);
    await expect(sheet(page)).toHaveAccessibleName(answered ? "Saved to Favourites" : `Saved: ${NAME}. Change lists`);
  });
}

test("unticking the only list a trail is in doesn't say it was removed from Favourites", async ({ page, context }) => {
  await serveMap(context);
  await openInOtherList(page);
  await heart(page).click();
  await expect(sheet(page)).toHaveAccessibleName(`Saved: ${NAME}. Change lists`);
  await sheet(page).getByRole("checkbox", { name: /Weekend walks/ }).uncheck();
  await expect(sheet(page)).toHaveAccessibleName(`Save ${NAME}`);
  await favourites(page).check();
  await expect(sheet(page)).toHaveAccessibleName("Saved to Favourites");
  await favourites(page).uncheck();
  await expect(sheet(page)).toHaveAccessibleName("Removed from Favourites");
});

/** In another tab, the person signs out and someone else signs in. */
async function someoneElseSignsIn(context: BrowserContext): Promise<void> {
  const other = await context.newPage();
  await other.goto("/you");
  await other.getByRole("button", { name: "Sign out", exact: true }).click();
  await expect(other.getByRole("button", { name: "Sign in", exact: true })).toBeVisible();
  await signInByEmail(other, newEmail("next-person"));
  await other.close();
}

for (const how of ["fail", "haven't answered when it's closed"]) {
  test(`the next person's save counts when the lists ${how}, though the last person had the trail saved`, async ({ page, context }) => {
    await serveMap(context);
    await openSignedIn(page, "first-person");
    await page.evaluate(() => localStorage.setItem("ta-downloads-auto", "off"));
    await save(page);
    await expect.poll(() => savedOnServer(page)).toEqual([FIXTURE_SLUG]);
    await CLOSE.Done(page);
    await page.reload(); // saved, by the list that's loaded
    await expect(heart(page)).toHaveText("Saved");
    await page.evaluate(() => localStorage.setItem("ta-downloads-auto", "on"));
    await someoneElseSignsIn(context);
    await expect(heart(page)).toHaveText("Save");
    await context.route(/\/v1\/me\/lists\?/, (route) => (how === "fail" ? route.abort() : undefined));
    await heart(page).click();
    if (how === "fail") await expect(sheet(page)).toContainText("Saved on this phone.");
    await CLOSE.Done(page);
    await expect(heart(page)).toHaveText("Saved");
    await expect.poll(() => savedOnServer(page)).toEqual([FIXTURE_SLUG]);
    await expect(words(page)).toHaveText([READY], { timeout: 20_000 });
    await context.unrouteAll({ behavior: "ignoreErrors" });
  });
}

test("the last person's saved trails, answered late, aren't taken for the next person's, whose own load", async ({ page, context }) => {
  await serveMap(context);
  await openSignedIn(page, "late-first-person");
  let asked = 0;
  let go = () => {};
  const held = new Promise<void>((done) => { go = done; });
  await context.route("**/v1/me/saved", async (route) => {
    const mine = ++asked === 1 ? FIXTURE_SLUG : ACT_SLUG;
    if (asked === 1) await held;
    await route.fulfill({ json: [mine] });
  });
  await page.reload();
  await expect.poll(() => asked).toBe(1);
  await someoneElseSignsIn(context);
  await expect.poll(() => asked).toBe(2);
  go();
  await settle(page);
  await expect(heart(page)).toHaveText("Save");
  expect(asked).toBe(2);
});

test("lists that don't answer leave a trail that's only in another list as it was", async ({ page, context }) => {
  await serveMap(context);
  await openInOtherList(page);
  await context.route(/\/v1\/me\/lists\?/, (route) => route.abort());
  const sent = saves(context);
  await heart(page).click();
  await expect(sheet(page)).toContainText("Saved on this phone.");
  await settle(page);
  expect(sent).toEqual([]);
  expect(await listed(page)).toEqual([]);
  await expect(button(page, "Download")).toBeAttached();
});

test("someone else's list of saved trails doesn't get what was saved before they signed in", async ({ page, context }) => {
  await serveMap(context);
  await openSignedIn(page, "someone-else-saved");
  await page.addInitScript(() => {
    localStorage.setItem("ta-downloads-auto", "off");
    // The list is asked for once the page is idle: not before `idle` is called.
    const waiting: (() => void)[] = [];
    window.requestIdleCallback = (fn) => waiting.push(() => fn({ didTimeout: false, timeRemaining: () => 50 }));
    Object.assign(window, { idle: () => { for (const fn of waiting.splice(0)) fn(); } });
  });
  await context.route("**/v1/me/saved", (route) => route.fulfill({ json: [] }));
  await page.reload();
  await save(page);
  await expect(favourites(page)).toBeChecked();
  await CLOSE.Done(page);
  await expect(heart(page)).toHaveText("Saved");
  await page.evaluate(() => localStorage.setItem("ta-session", "another tab's sign-in")); // lib/signed-in.ts
  await page.evaluate(() => (window as unknown as { idle: () => void }).idle());
  await expect(heart(page)).toHaveText("Save");
});

for (const first of ["the lists", "Done"]) {
  test(`the lists answering as the sheet closes, ${first} first, saves once`, async ({ page, context }) => {
    await serveMap(context);
    await openSignedIn(page, "same-time");
    await page.evaluate(() => {
      const real = window.fetch;
      window.fetch = async (...args) => {
        const res = await real(...args);
        if (!String(args[0]).startsWith("/v1/me/lists?")) return res;
        const text = await res.text();
        await new Promise<void>((answer) => Object.assign(window, { answer }));
        return Object.assign(new Response(text), { json: async () => JSON.parse(text) });
      };
    });
    const sent = saves(context);
    await save(page);
    await page.waitForFunction(() => "answer" in window);
    await page.evaluate((first) => {
      const { answer } = window as unknown as { answer: () => void };
      const dialog = document.querySelector<HTMLDialogElement>("dialog.sheet[open]");
      if (first === "Done") dialog?.addEventListener("close", answer, { capture: true });
      else answer();
      dialog?.querySelector<HTMLElement>(".sheet-foot button")?.click();
    }, first);
    await expect(sheet(page)).toHaveCount(0);
    await expect.poll(() => savedOnServer(page)).toEqual([FIXTURE_SLUG]);
    await settle(page);
    expect(sent).toHaveLength(1);
    await expect(heart(page)).toHaveText("Saved");
  });
}

test("with the setting off, saving doesn't download", async ({ page, context }) => {
  await serveMap(context);
  await openSignedIn(page, "off");
  await page.evaluate(() => localStorage.setItem("ta-downloads-auto", "off"));
  await save(page);
  await expect(favourites(page)).toBeChecked();
  const download = sheetBox(page).getByRole("button", { name: "Download", exact: true });
  await expect(download).toBeVisible();
  await expect(sheetWords(page)).toHaveCount(0);
  expect(await listed(page)).toEqual([]);
  // It's still there to tap.
  await download.click();
  await expect(sheetBox(page).getByRole("status")).toBeFocused();
  await expect(sheetWords(page)).toHaveText([READY], { timeout: 20_000 });
});

test("saving with no signal queues the download, which finishes when signal is back", async ({ page, context }) => {
  await serveMap(context);
  await openSignedIn(page, "no-signal");
  await context.setOffline(true);
  await save(page);
  await expect(sheet(page)).toHaveAccessibleName("Saved to Favourites");
  await expect(sheet(page)).toContainText("Saved on this phone.");
  await expect(sheetWords(page)).toHaveText(["Paused. Carries on when you have signal"]);
  await expect(sheetBox(page).getByRole("status")).toHaveText("Paused. Carries on when you have signal");
  expect(await sheetViolations(page)).toEqual([]);
  await context.setOffline(false);
  await expect(sheetWords(page)).toHaveText([READY], { timeout: 20_000 });
  await expect.poll(() => savedOnServer(page)).toContain(FIXTURE_SLUG);
});

test("saving works when the download's code can't load, and says the download didn't finish", async ({ page, context }) => {
  await serveMap(context);
  await openSignedIn(page, "no-code");
  const giveBack = await loseCode(page, context, 'trailaroo-downloads"');
  await save(page);
  await expect(sheet(page)).toHaveAccessibleName("Saved to Favourites");
  await expect(favourites(page)).toBeChecked();
  await expect(sheetWords(page)).toHaveText(["Download didn't finish."]);
  await expect(sheetBox(page).getByRole("status")).toHaveText("Download didn't finish");
  await expect.poll(() => savedOnServer(page)).toContain(FIXTURE_SLUG);
  await giveBack();
  await sheetBox(page).getByRole("button", { name: "Try again" }).click();
  await expect(sheetWords(page)).toHaveText([READY], { timeout: 20_000 });
  await sheet(page).getByRole("button", { name: "Done" }).click();
  await expect(page.getByRole("button", { name: "Saved", exact: true })).toHaveAttribute("aria-pressed", "true");
});

test("saving works, and starts the download, when only the words for it can't load", async ({ page, context }) => {
  await serveMap(context);
  await failCode(context, "data-boxed", () => true);
  await signInByEmail(page, newEmail("no-words"));
  await page.goto(trailUrl);
  await save(page);
  await expect(favourites(page)).toBeChecked();
  await expect.poll(() => savedOnServer(page)).toContain(FIXTURE_SLUG);
  await expect.poll(async () => (await listed(page)).length).toBe(1);
  await expect(sheetWords(page)).toHaveCount(0);
});

test("saving with no room says so, and is still saved", async ({ page, context }) => {
  await serveMap(context);
  await page.addInitScript(() => { StorageManager.prototype.estimate = async () => ({ quota: 60_000_000, usage: 59_000_000 }); });
  await openSignedIn(page, "no-room");
  await save(page);
  await expect(sheetWords(page)).toHaveText(["Not enough room on this phone"], { timeout: 15_000 });
  await expect(favourites(page)).toBeChecked();
  await expect(sheetBox(page).getByRole("button", { name: "Download", exact: true })).toBeVisible();
  expect(await sheetViolations(page)).toEqual([]);
  await expect.poll(() => savedOnServer(page)).toContain(FIXTURE_SLUG);
});

test("unsaving keeps the download", async ({ page, context }) => {
  await serveMap(context);
  await openSignedIn(page, "unsave");
  await save(page);
  await expect(sheetWords(page)).toHaveText([READY], { timeout: 20_000 });
  await favourites(page).uncheck();
  await expect(sheet(page)).toHaveAccessibleName("Removed from Favourites");
  await expect(sheetWords(page)).toHaveText([/^Still on this phone\s*\d+(\.\d)?\sMB$/]);
  await expect(favourites(page)).toBeFocused();
  expect(await listed(page)).toMatchObject([{ state: "ready" }]);
  expect(await sheetViolations(page)).toEqual([]);
  // What's shown can be read, even though "Works offline" was the last thing read out.
  await expect(sheetBox(page).locator(".status-line[aria-hidden]")).toHaveCount(0);

  await sheetBox(page).getByRole("button", { name: "Delete download" }).click();
  await expect(sheetWords(page)).toHaveText(["Download deleted"]);
  await expect(sheetBox(page).getByRole("status")).toBeFocused();
  await expect.poll(() => stored(page)).toEqual({ downloads: 0, tiles: 0 });
  expect(await sheetViolations(page)).toEqual([]);
  // Saved again: downloaded again.
  await favourites(page).check();
  await expect(sheetWords(page)).toHaveText([READY], { timeout: 20_000 });
});

test("unticking the last list reads out that the download is still on this phone, and leaves focus on the box", async ({ page, context }) => {
  await unsaveDownloaded(page, context, "still");
  await expect(sheetBox(page).getByRole("status")).toHaveText("Still on this phone");
  await expect(favourites(page)).toBeFocused();
  await expect(sheetBox(page).locator(".status-line[aria-hidden]")).toHaveCount(0); // its size is only there
});

test("the Save sheet saves on this phone when the lists don't answer within 10 seconds", async ({ page, context }) => {
  await serveMap(context);
  await openSignedIn(page, "no-lists");
  await context.route("**/v1/me/lists?trail=*", () => {}); // never answered
  await save(page);
  await expect(sheet(page)).toContainText("Saved on this phone. Your lists update when you're back online.", { timeout: 14_000 });
  await expect(sheetWords(page)).toHaveText([READY], { timeout: 20_000 });
  await context.unrouteAll({ behavior: "ignoreErrors" });
});

test("a download that can't be deleted stays, and says so", async ({ page, context }) => {
  await serveMap(context);
  await openSignedIn(page, "undeleted");
  await loseCode(page, context, 'trailaroo-downloads"');
  await page.evaluate(() => localStorage.setItem("ta-downloads-auto", "off"));
  await save(page);
  await favourites(page).uncheck();
  await setList(page, { state: "ready", bytes: 6_400_000 });
  const remove = sheetBox(page).getByRole("button", { name: "Delete download" });
  await remove.click();
  await expect(sheetWords(page)).toHaveText([/^Still on this phone\s*6\.4\sMB$/, "Couldn't delete the download. Try again."]);
  await expect(sheetBox(page).getByRole("status")).toHaveText("Couldn't delete the download. Try again.");
  await expect(remove).toBeVisible();
});

// Deleting with no signal, in the Save sheet and in Saved: the map can't be fetched again out there, so it asks first.
const question = (page: Page, name: string) => page.getByRole("dialog", { name: `Delete ${name} download?` });
const NEVER_AGAIN = "This trail is no longer listed, so you can't download it again.";
const CANT_UNDO = "This trail won't work offline any more, and you can't download it again until you have signal.";
const NO_DELETE = {
  "Keep it": (dialog: Locator) => dialog.getByRole("button", { name: "Keep it" }).press("Enter"),
  Escape: (dialog: Locator) => dialog.press("Escape"),
  "the close button": (dialog: Locator) => dialog.getByRole("button", { name: "Close" }).press("Enter"),
};
/** No signal, once the page knows it. */
const loseSignal = (page: Page, context: BrowserContext) =>
  expect(async () => {
    await context.setOffline(true);
    expect(await page.evaluate(() => navigator.onLine)).toBe(false);
  }).toPass({ timeout: 15_000 });
/** The browser knows there's no signal, and hasn't told the page yet. */
const signalJustLost = (page: Page) => page.evaluate(() => Object.defineProperty(navigator, "onLine", { get: () => false }));
/**
 * Two quick taps in one place, by touch on the phone. The times are given, so a slow machine can't pull them apart.
 * `between`: what the page does before the second one. Returns what each one landed on.
 */
async function doubleTap(page: Page, context: BrowserContext, on: Locator, isMobile: boolean, between: () => Promise<unknown> = async () => {}): Promise<string[]> {
  await on.scrollIntoViewIfNeeded();
  const { x, y, width, height } = z.object({ x: z.number(), y: z.number(), width: z.number(), height: z.number() }).parse(await on.boundingBox());
  const at = { x: x + width / 2, y: y + height / 2 };
  await page.evaluate(() => {
    const tapped: string[] = [];
    Object.assign(window, { tapped });
    window.addEventListener("click", (e) => { if (e.target instanceof Element) tapped.push(`${e.detail} ${e.target.id || e.target.closest("button")?.ariaLabel || e.target.textContent}`); }, true);
  });
  if (isMobile) {
    const cdp = await context.newCDPSession(page);
    const now = Date.now() / 1000;
    for (const after of [0, 0.1]) {
      if (after) await between();
      await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [at], timestamp: now + after });
      await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [], timestamp: now + after + 0.02 });
    }
    await cdp.detach();
  } else {
    await page.mouse.click(at.x, at.y);
    await between();
    await page.mouse.down({ clickCount: 2 });
    await page.mouse.up({ clickCount: 2 });
  }
  const tapped = () => page.evaluate(() => (window as unknown as { tapped: string[] }).tapped);
  await expect.poll(async () => (await tapped()).length).toBe(2);
  return tapped();
}
/** Puts something all over the screen, so it's what lies under the question. */
const layUnder = (page: Page, selector: string) => page.addStyleTag({ content: `${selector} { position: fixed; inset: 0; width: 100vw; height: 100vh; border-radius: 0; }` });
/** Another tab with the app open. Returns what deletes the fixture trail's download there. */
async function anotherTab(context: BrowserContext): Promise<() => Promise<void>> {
  const other = await context.newPage();
  await other.goto("/privacy");
  await other.addScriptTag({ content: code });
  return () => other.evaluate((id) => (window as unknown as WithDownloader).downloader.downloads.remove(id), OSM_ID);
}
/** Downloads the trail by saving it, then unsaves it. Returns the button that deletes the download. */
async function unsaveDownloaded(page: Page, context: BrowserContext, tag: string): Promise<Locator> {
  await serveMap(context);
  await openSignedIn(page, tag);
  await save(page);
  await expect(sheetWords(page)).toHaveText([READY], { timeout: 20_000 });
  await favourites(page).uncheck();
  await expect(sheetWords(page)).toHaveText([/^Still on this phone/]);
  return sheetBox(page).getByRole("button", { name: "Delete download" });
}

test("with no signal, Delete download in the Save sheet asks first", async ({ page, context }) => {
  const remove = await unsaveDownloaded(page, context, "ask");
  const ask = question(page, NAME);
  await loseSignal(page, context);
  for (const [how, no] of Object.entries(NO_DELETE)) {
    await test.step(how, async () => {
      await openAgain(remove, ask);
      await expect(ask).toContainText(CANT_UNDO);
      await no(ask);
      await expect(ask).toHaveCount(0);
      await expect(sheet(page)).toBeVisible();
      await expect(remove).toBeFocused();
      expect(await listed(page)).toMatchObject([{ state: "ready" }]);
      expect((await stored(page)).downloads).toBe(1);
    });
  }
  await openAgain(remove, ask);
  expect(await sheetViolations(page)).toEqual([]);
  // A long name leaves the close button its 44 px, and nothing is cut off with text twice the size.
  await page.setViewportSize({ width: 320, height: 720 });
  await page.evaluate(() => { document.documentElement.style.fontSize = "200%"; });
  expect((await ask.getByRole("button", { name: "Close" }).boundingBox())?.width).toBe(44);
  expect(await ask.evaluate((el) => [el, ...el.querySelectorAll(".btn")].filter((e) => e.scrollWidth > e.clientWidth + 1).map((e) => e.outerHTML))).toEqual([]);
  // Everything ends at the sheet's margin, and each word of the title is on one line.
  expect(await ask.evaluate((el) => {
    const { right } = el.getBoundingClientRect();
    return [...el.querySelectorAll(".btn, h2, p")].filter((e) => e.getBoundingClientRect().right > right - 15.5).map((e) => e.outerHTML);
  })).toEqual([]);
  expect(await ask.getByRole("heading").evaluate((h) => {
    const text = h.firstChild;
    return [...(text?.textContent ?? "").matchAll(/\S+/g)].filter((word) => {
      const range = document.createRange();
      if (text) { range.setStart(text, word.index); range.setEnd(text, word.index + word[0].length); }
      return range.getClientRects().length > 1;
    }).map(String);
  })).toEqual([]);
  await ask.getByRole("button", { name: "Delete download" }).press("Enter");
  await expect(sheetWords(page)).toHaveText(["Download deleted"]);
  await expect(ask).toHaveCount(0);
  await expect(sheet(page)).toBeVisible();
  await expect(sheetBox(page).getByRole("status")).toBeFocused();
  await expect.poll(() => stored(page)).toEqual({ downloads: 0, tiles: 0 });
});

test("the Save sheet's question stays when signal is back, and still deletes", async ({ page, context }) => {
  const remove = await unsaveDownloaded(page, context, "ask-signal");
  await loseSignal(page, context);
  await remove.click();
  await expect(question(page, NAME)).toBeVisible();
  await context.setOffline(false);
  await expect.poll(() => page.evaluate(() => navigator.onLine)).toBe(true);
  await expect(question(page, NAME)).toBeVisible();
  await question(page, NAME).getByRole("button", { name: "Delete download" }).click();
  await expect(sheetWords(page)).toHaveText(["Download deleted"]);
  await expect.poll(() => stored(page)).toEqual({ downloads: 0, tiles: 0 });
});

test("the Save sheet's question goes when the download is deleted in another tab", async ({ page, context }) => {
  const remove = await unsaveDownloaded(page, context, "ask-gone");
  const removeThere = await anotherTab(context);
  await page.bringToFront();
  await loseSignal(page, context);
  await remove.click();
  await expect(question(page, NAME)).toBeVisible();
  const said = await readOut(page);
  await removeThere();
  await expect(question(page, NAME)).toHaveCount(0);
  await expect(sheet(page)).toBeVisible();
  await expect(sheetWords(page)).toHaveCount(0);
  await expect(sheet(page).getByRole("button", { name: "Close" })).toBeFocused();
  expect(await said()).toEqual([]);
  // It doesn't come back with a new download.
  await setList(page, { state: "ready", bytes: 6_400_000 });
  await expect(remove).toBeVisible();
  await expect(question(page, NAME)).toHaveCount(0);
});

test("a double tap on the Save sheet's Delete download only asks", async ({ page, context, isMobile }) => {
  const remove = await unsaveDownloaded(page, context, "ask-twice");
  await loseSignal(page, context);
  await layUnder(page, "dialog dialog .btn-danger"); // over it, as it can be on a phone: the second tap lands on the question
  expect(await doubleTap(page, context, remove, isMobile)).toEqual(["1 Delete download", "2 Delete download"]);
  await expect(question(page, NAME)).toBeVisible();
  await settle(page);
  expect((await stored(page)).downloads).toBe(1);
});

test("a double tap on the Save sheet's question deletes once, and doesn't press Done under it", async ({ page, context, isMobile }) => {
  const remove = await unsaveDownloaded(page, context, "ask-under");
  await loseSignal(page, context);
  await remove.click();
  await layUnder(page, ".sheet-foot > .btn");
  const confirm = question(page, NAME).getByRole("button", { name: "Delete download" });
  expect(await doubleTap(page, context, confirm, isMobile)).toEqual(["1 Delete download", "2 Done"]);
  await expect(sheetWords(page)).toHaveText(["Download deleted"]);
  await expect(question(page, NAME)).toHaveCount(0);
  await expect(sheet(page)).toBeVisible();
  await expect.poll(() => stored(page)).toEqual({ downloads: 0, tiles: 0 });
  await sheet(page).getByRole("button", { name: "Done" }).click(); // the next tap counts
  await expect(sheet(page)).toHaveCount(0);
});

test("after the Save sheet's question, the very next separate tap counts", async ({ page, context }) => {
  const remove = await unsaveDownloaded(page, context, "ask-next");
  await loseSignal(page, context);
  await remove.click();
  await question(page, NAME).getByRole("button", { name: "Delete download" }).click();
  await sheet(page).getByRole("button", { name: "Done" }).click();
  await expect(sheet(page)).toHaveCount(0);
  await expect.poll(() => stored(page)).toEqual({ downloads: 0, tiles: 0 });
});

test("the Save sheet asks for every download that works offline, also one with a newer map", async ({ page, context }) => {
  await serveMap(context);
  await openSignedIn(page, "ask-states");
  await page.evaluate(() => localStorage.setItem("ta-downloads-auto", "off"));
  await save(page);
  await favourites(page).uncheck();
  await loseSignal(page, context);
  for (const state of ["ready", "newer-map", "updating"]) {
    await setList(page, { state, bytes: 6_400_000 });
    await openAgain(sheetBox(page).getByRole("button", { name: "Delete download" }), question(page, NAME));
    await NO_DELETE["Keep it"](question(page, NAME));
    await expect(question(page, NAME), state).toHaveCount(0);
  }
});

test("the Save sheet asks from the moment signal goes", async ({ page, context }) => {
  const remove = await unsaveDownloaded(page, context, "ask-at-once");
  await signalJustLost(page);
  await remove.click();
  await expect(question(page, NAME)).toBeVisible();
  expect((await stored(page)).downloads).toBe(1);
});

test("in the Save sheet, a download that doesn't work offline is deleted in one tap with no signal", async ({ page, context }) => {
  await serveMap(context);
  await openSignedIn(page, "ask-not");
  await page.evaluate(() => localStorage.setItem("ta-downloads-auto", "off"));
  await save(page);
  await favourites(page).uncheck();
  await loseSignal(page, context);
  await setList(page, { state: "paused" });
  await sheetBox(page).getByRole("button", { name: "Delete download" }).click();
  await expect(sheetWords(page)).toHaveText(["Download deleted"]);
});

test("an unfinished download of a trail that's unsaved isn't called \"on this phone\"", async ({ page, context }) => {
  await serveMap(context);
  await openSignedIn(page, "unfinished");
  await page.evaluate(() => localStorage.setItem("ta-downloads-auto", "off"));
  await save(page);
  await favourites(page).uncheck();
  await expect(sheetWords(page)).toHaveCount(0); // nothing here, so nothing to say
  await expect(sheetBox(page).getByRole("button")).toHaveCount(0);
  for (const [entry, line] of [[{ state: "paused" }, "Paused. Carries on when you have signal"], [{ state: "broken", bytes: 6_400_000 }, "Needs downloading again"]] as const) {
    await setList(page, entry);
    await expect(sheetWords(page)).toHaveText([line]);
    await expect(sheetBox(page).getByRole("button")).toHaveText(["Delete download"]);
  }
});

test("a downloaded trail's card says Works offline", async ({ page, context }) => {
  await serveMap(context);
  await signInByEmail(page, newEmail("card"));
  await page.goto("/explore?q=Hermitage");
  const card = page.locator(".pcard").filter({ hasText: "Hermitage Foreshore Walk" });
  const mark = card.getByText("Works offline");
  await expect(card).toBeVisible();
  await expect(mark).toHaveCount(0);
  await card.getByRole("button", { name: "Save Hermitage Foreshore Walk" }).click();
  await expect(sheetWords(page)).toHaveText([READY], { timeout: 20_000 });
  await sheet(page).getByRole("button", { name: "Done" }).click();
  await expect(page.locator("dialog.sheet")).toHaveCount(0); // it's inside the card, with the same words
  await expect(mark).toBeVisible();
  await expect(page.getByText("Works offline")).toHaveCount(1);
  await page.reload();
  await expect(mark).toBeVisible();
  expect(await violationsIn(page, ".pcard")).toEqual([]);
  // Only a whole copy: not one that lost a piece, nor one that's still coming.
  for (const [state, shown] of [["broken", 0], ["newer-map", 1], ["downloading", 0], ["updating", 1], ["paused", 0]] as const) {
    await setList(page, { state });
    await expect(mark).toHaveCount(shown);
  }
});

/** Chrome's offer to install the app, which a test browser never makes. */
const offerInstall = (page: Page) =>
  page.evaluate(() => {
    const counts = window as unknown as { prompts?: number };
    counts.prompts ??= 0;
    window.dispatchEvent(Object.assign(new Event("beforeinstallprompt", { cancelable: true }), { prompt: async () => { counts.prompts = (counts.prompts ?? 0) + 1; return { outcome: "dismissed" }; } }));
  });

test("on Android in the browser, an Install button is offered once a trail is downloaded", async ({ page, context }) => {
  await serveMap(context);
  await openSignedIn(page, "install");
  await offerInstall(page); // before the sheet, or any of its code, is there
  const go = await holdMap(page, context);
  await save(page);
  const install = sheet(page).getByRole("button", { name: "Install Trailaroo" });
  await expect(sheetWords(page)).toHaveText([/^Downloading, \d+%$/]);
  await expect(install).toHaveCount(0);
  go();
  await expect(sheetWords(page)).toHaveText([READY], { timeout: 20_000 });
  await expect(install).toBeVisible();
  expect(await sheetViolations(page)).toEqual([]);
  await install.click();
  expect(await page.evaluate(() => (window as unknown as { prompts: number }).prompts)).toBe(1);
  await expect(install).toHaveCount(0); // an offer can be used once
  await expect(sheetBox(page).getByRole("status")).toBeFocused();
  await offerInstall(page);
  await expect(install).toBeVisible();
  // Installed from the browser's own menu instead.
  await install.focus();
  await page.evaluate(() => window.dispatchEvent(new Event("appinstalled")));
  await expect(install).toHaveCount(0);
  await expect(sheetBox(page).getByRole("status")).toBeFocused();
});

test("when Install goes from a sheet with nothing to read out, focus goes to its close button", async ({ page, context }) => {
  await serveMap(context);
  await openSignedIn(page, "install-later");
  await save(page);
  await expect(sheetWords(page)).toHaveText([READY], { timeout: 20_000 });
  await CLOSE.Done(page);
  await heart(page).click(); // downloaded already, so nothing is announced
  await offerInstall(page);
  const install = sheet(page).getByRole("button", { name: "Install Trailaroo" });
  const close = sheet(page).getByRole("button", { name: "Close" });
  await expect(sheetBox(page).getByRole("status")).toHaveText("");
  await install.click();
  await expect(install).toHaveCount(0);
  await expect(close).toBeFocused();
  await offerInstall(page);
  await expect(install.locator('[translate="no"]')).toHaveText("Trailaroo");
  await install.focus();
  await page.evaluate(() => window.dispatchEvent(new Event("appinstalled")));
  await expect(install).toHaveCount(0);
  await expect(close).toBeFocused();
});

/** Small storage is full: what's there stays, and nothing new can be written. */
const fillStorage = (page: Page) =>
  page.addInitScript(() => {
    const set = Storage.prototype.setItem;
    Storage.prototype.setItem = function (key, value) {
      if (this.getItem(key) === null) throw new DOMException("full", "QuotaExceededError");
      set.call(this, key, value);
    };
  });

test("with small storage full, a downloaded trail's page and its Save sheet still say it works offline", async ({ page, context }) => {
  await serveMap(context);
  await openSignedIn(page, "full");
  await save(page);
  await expect(sheetWords(page)).toHaveText([READY], { timeout: 20_000 });
  await fillStorage(page);
  await page.goto(trailUrl);
  await expect(words(page)).toHaveText([READY]);
  await heart(page).click();
  await expect(sheetWords(page)).toHaveText([READY]);
  // One that isn't here still can't be downloaded.
  await page.goto(`/trails/${ACT_SLUG}`);
  await expect(page.getByRole("link", { name: "Start this trail" })).toBeVisible();
  await settle(page);
  await expect(button(page, "Download")).toHaveCount(0);
});

test("without the browser's offer there's no Install button", async ({ page, context }) => {
  await serveMap(context);
  await openSignedIn(page, "no-install");
  await save(page);
  await expect(sheetWords(page)).toHaveText([READY], { timeout: 20_000 });
  await expect(sheet(page).getByRole("button", { name: /Install/ })).toHaveCount(0);
});

test.describe("in a browser on an iPhone", () => {
  test.use({ userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.5 Mobile/15E148 Safari/604.1" });

  test("the guide comes before the first download, which can still go ahead", async ({ page, context }) => {
    const map = await serveMap(context);
    await page.goto(trailUrl);
    await expect(page.locator(".trail-map .map-modes")).toBeVisible({ timeout: 15_000 }); // the page's own map has all it wants
    const asked = map.requests.length;
    await button(page, "Download").click();
    const guide = page.getByRole("dialog");
    await expect(guide).toContainText("To use this offline, add Trailaroo to your Home Screen, open it there and download this trail.");
    await expect(guide.locator('[translate="no"]')).toHaveText("Trailaroo");
    expect(await violations(page)).toEqual([]);
    // Closed without choosing: nothing is downloaded, and focus is back where it was.
    await guide.getByRole("button", { name: "Close" }).click();
    await expect(guide).toBeHidden();
    await expect(button(page, "Download")).toBeFocused();
    expect(await listed(page)).toEqual([]);
    expect(map.requests.length).toBe(asked);

    await button(page, "Download").click();
    await guide.getByRole("button", { name: "Download here anyway" }).click();
    await expect(guide).toBeHidden();
    await expect(status(page)).toBeFocused();
    await expect(words(page)).toHaveText(READY, { timeout: 20_000 });

    // That was for this trail: repairing it needs no guide, and another trail has its own.
    await page.evaluate(() => localStorage.setItem("ta-downloads-auto", "off")); // so the app doesn't repair it first
    await change(page, "lose a tile");
    await page.reload();
    await button(page, "Download").click();
    await expect(guide).toBeHidden();
    await expect(words(page)).toHaveText([READY], { timeout: 20_000 });
    await page.goto(`/trails/${ACT_SLUG}`);
    await button(page, "Download").click();
    await expect(guide).toBeVisible();
    expect(await listed(page)).toHaveLength(1);
  });

  test("in Safari on an iPhone, saving shows the guide", async ({ page, context }) => {
    const map = await serveMap(context);
    await openSignedIn(page, "iphone");
    await expect(page.locator(".trail-map .map-modes")).toBeVisible({ timeout: 15_000 }); // the page's own map has all it wants
    const asked = map.requests.length;
    await save(page);
    const guide = sheet(page).getByRole("note");
    await expect(guide).toContainText("Add to Home Screen first");
    await expect(guide).toContainText("To use this offline, add Trailaroo to your Home Screen, open it there and download this trail.");
    await expect(guide.locator('[translate="no"]')).toHaveText("Trailaroo");
    await expect(favourites(page)).toBeChecked();
    await expect.poll(() => savedOnServer(page)).toContain(FIXTURE_SLUG);
    expect(await sheetViolations(page)).toEqual([]);
    expect(await listed(page)).toEqual([]);
    expect(map.requests.length).toBe(asked);

    await guide.getByRole("button", { name: "Download here anyway" }).click();
    await expect(guide).toHaveCount(0);
    await expect(sheetBox(page).getByRole("status")).toBeFocused();
    await expect(sheetWords(page)).toHaveText([READY], { timeout: 20_000 });

    // It has a download now, so saving it again needs no guide. The next trail has its own.
    await favourites(page).uncheck();
    await favourites(page).check();
    await expect(sheetWords(page)).toHaveText([READY]);
    await expect(guide).toHaveCount(0);
    await page.goto(`/trails/${ACT_SLUG}`);
    await save(page);
    await expect(guide).toBeVisible();
    await expect(favourites(page)).toBeChecked();
    expect(await listed(page)).toHaveLength(1);
  });
});

// ---------- The record screen ----------

const recordUrl = `/record?trail=${FIXTURE_SLUG}`;
const recordBox = (page: Page) => page.locator(".ready .dl");
const recordWords = (page: Page) => recordBox(page).locator(".status-line");
const needsSignal = (page: Page) => recordBox(page).getByText("Without it, the map needs signal.", { exact: true });
const startRecording = (page: Page) => page.getByRole("button", { name: "Start recording" });
const isRecording = (page: Page) => expect(page.getByRole("button", { name: "Pause", exact: true })).toBeVisible();
const recordViolations = (page: Page) => violationsIn(page, ".ready");
const autoOff = (page: Page) => page.addInitScript(() => localStorage.setItem("ta-downloads-auto", "off"));

/** Allows location, at the fixture trail's start. */
async function atTheTrail(page: Page, context: BrowserContext): Promise<void> {
  const { start } = z.object({ start: z.tuple([z.number(), z.number()]) }).parse(await (await page.request.get(`/v1/trails/${FIXTURE_SLUG}`)).json());
  await startGps(context, page, start);
}

/** Counts the downloads begun: each asks for the trail's page once, unless it's tried again. */
async function countBegun(context: BrowserContext, answer?: number): Promise<() => number> {
  let begun = 0;
  await context.route(`**${trailUrl}`, (route) => {
    if (!route.request().headers()["x-offline-download"]) return route.fallback();
    begun++;
    return answer ? route.fulfill({ status: answer }) : route.fallback();
  });
  return () => begun;
}

test("starting a trail downloads it without holding up the hike", async ({ page, context }) => {
  await serveMap(context);
  const slow = new Promise((done) => setTimeout(done, 5000));
  await context.route("https://tiles.trailaroo.com/**", async (route) => { await slow; await route.fallback(); });
  const begun = await countBegun(context);
  await atTheTrail(page, context);
  await page.goto("/privacy");
  const said = await readOut(page);
  await page.getByRole("link", { name: "Record" }).first().click(); // within the app, so the notes above go on
  await expect(startRecording(page)).toBeVisible();
  await expect(recordBox(page)).toHaveCount(0); // no trail to follow, so nothing about its map
  await page.evaluate((url) => { history.pushState(null, "", url); }, recordUrl);
  await expect(page.getByText("Hermitage Foreshore Walk")).toBeVisible();
  await expect(startRecording(page)).toBeEnabled({ timeout: 1000 });
  const running = page.getByRole("radio", { name: "Running", exact: true });
  await running.focus();
  await expect(recordWords(page)).toHaveText([/^Downloading, \d+%$/]);
  await expect(recordBox(page)).not.toContainText("Works offline");
  await expect(recordBox(page).getByRole("button")).toHaveCount(0);
  await expect(needsSignal(page)).toHaveCount(0);
  expect(await recordViolations(page)).toEqual([]);

  await expect(recordWords(page)).toHaveText(["Works offline"], { timeout: 30_000 });
  await expect(needsSignal(page)).toHaveCount(0);
  await expect(running).toBeFocused();
  expect(await said()).toEqual(["page: Waiting to download", "page: Downloading", "page: Works offline"]);
  expect(begun()).toBe(1);
  expect(await recordViolations(page)).toEqual([]);
});

test("recording starts while the trail is still downloading, and the download carries on", async ({ page, context }) => {
  await serveMap(context);
  let go = () => {};
  const held = new Promise<void>((done) => { go = done; });
  await context.route("https://tiles.trailaroo.com/**", async (route) => { await held; await route.fallback(); });
  const begun = await countBegun(context);
  await atTheTrail(page, context);
  await page.goto(recordUrl);
  await expect(recordWords(page)).toHaveText([/^Downloading, \d+%$/]);
  await startRecording(page).click();
  await isRecording(page);
  go();
  await expect.poll(async () => (await listed(page))[0]?.state, { timeout: 30_000 }).toBe("ready");
  await expect(page.getByRole("button", { name: "Pause", exact: true })).toBeVisible();
  expect(begun()).toBe(1);
});

test("no signal and no download", async ({ page, context }) => {
  await serveMap(context);
  await atTheTrail(page, context);
  await openSettled(page);
  await page.waitForFunction(() => navigator.serviceWorker.ready.then(() => !!navigator.serviceWorker.controller));
  await context.setOffline(true);
  await page.getByRole("link", { name: "Start this trail" }).click();
  await expect(recordWords(page)).toHaveText(["Paused. Carries on when you have signal"], { timeout: 15_000 });
  await expect(needsSignal(page)).toBeVisible();
  await expect(recordBox(page)).not.toContainText("Works offline");
  expect(await recordViolations(page)).toEqual([]);
  await startRecording(page).click();
  await isRecording(page);
  // Signal on the way: the download carries on by itself.
  await context.setOffline(false);
  await expect.poll(async () => (await listed(page))[0]?.state, { timeout: 30_000 }).toBe("ready");
});

test("a downloaded trail opens on the record screen from its download, and nothing is fetched again", async ({ page, context }) => {
  const map = await serveMap(context);
  await downloadHere(page);
  const asked = map.requests.length;
  const begun = await countBegun(context);
  await page.goto(recordUrl);
  await expect(recordWords(page)).toHaveText(["Works offline"]);
  await expect(recordBox(page).getByRole("status")).toHaveText("");
  // The trail was never kept by "Start this trail", so with no signal only the download has it.
  await context.setOffline(true);
  await page.reload();
  await expect(page.getByText("Hermitage Foreshore Walk")).toBeVisible();
  await expect(recordWords(page)).toHaveText(["Works offline"]);
  await expect(needsSignal(page)).toHaveCount(0);
  await expect(startRecording(page)).toBeEnabled();
  expect(begun()).toBe(0);
  expect(map.requests.length).toBe(asked);
});

test("the record screen notices a missing piece, and says the map needs signal once there's none", async ({ page, context }) => {
  await serveMap(context);
  await downloadHere(page);
  await autoOff(page); // so it isn't repaired
  await page.goto("/record");
  await expect(startRecording(page)).toBeVisible();
  await page.waitForLoadState();
  await page.evaluate(() => new Promise((done) => requestIdleCallback(done)));
  await expect.poll(async () => (await listed(page))[0]?.state).toBe("ready");
  await change(page, "lose a tile"); // after the app's own look on opening
  await page.evaluate((url) => { history.pushState(null, "", url); }, recordUrl);
  await expect(recordWords(page)).toHaveText(["Needs downloading again"]);
  await expect(needsSignal(page)).toHaveCount(0);
  await context.setOffline(true);
  await expect(needsSignal(page)).toBeVisible();
});

test("with automatic downloads off, the record screen offers the download", async ({ page, context }) => {
  const map = await serveMap(context);
  await autoOff(page);
  await page.goto(recordUrl);
  const get = recordBox(page).getByRole("button", { name: "Download", exact: true });
  await expect(get).toBeVisible();
  await expect(recordWords(page)).toHaveCount(0);
  await expect(needsSignal(page)).toBeVisible();
  await expect(startRecording(page)).toBeEnabled();
  expect(await recordViolations(page)).toEqual([]);
  expect(await listed(page)).toEqual([]);
  expect(map.requests).toEqual([]);

  await get.focus();
  await page.keyboard.press("Enter");
  await expect(recordBox(page).getByRole("status")).toBeFocused();
  await expect(needsSignal(page)).toHaveCount(0);
  await expect(recordWords(page)).toHaveText(["Works offline"], { timeout: 20_000 });
  await expect(recordBox(page).getByRole("status")).toBeFocused();
});

test("a private window's record screen has no Download button, and still records", async ({ page, context }) => {
  await serveMap(context);
  await page.addInitScript(() => { delete (Navigator.prototype as { serviceWorker?: unknown }).serviceWorker; });
  await atTheTrail(page, context);
  await page.goto(recordUrl);
  await expect(page.locator(".ready .row", { hasText: "Map" })).toHaveText("MapThe map needs a connection.");
  await expect(page.getByRole("button", { name: "Download", exact: true })).toHaveCount(0);
  expect(await listed(page)).toEqual([]);
  await startRecording(page).click();
  await isRecording(page);
});

test("a trail's download starts once per opening, whatever else happens on the screen", async ({ page, context }) => {
  await serveMap(context);
  const begun = await countBegun(context, 404); // the download fails at once
  let down = true;
  await context.route(`**/v1/trails/${FIXTURE_SLUG}`, (route) => (down ? route.fulfill({ status: 503 }) : route.fallback()));
  await atTheTrail(page, context);
  await page.goto(recordUrl);
  await expect(page.getByText("Couldn't load the trail.")).toBeVisible();
  await expect(recordBox(page)).toHaveCount(0);
  expect(await listed(page)).toEqual([]); // nothing begun for a trail that may not exist
  down = false;
  await page.getByRole("button", { name: "Try again" }).click();
  await expect(recordWords(page)).toHaveText(["Download didn't finish."], { timeout: 15_000 });
  expect(begun()).toBe(1);

  await startRecording(page).click();
  await isRecording(page);
  await page.clock.runFor(3000);
  await page.getByRole("button", { name: "Finish", exact: true }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Finish", exact: true }).click();
  await page.getByRole("button", { name: "Record another" }).click();
  await expect(recordWords(page)).toHaveText(["Download didn't finish."]);
  expect(begun()).toBe(1);

  await recordBox(page).getByRole("button", { name: "Try again" }).click();
  await expect.poll(begun).toBe(2);
});

test("opening onto a recording under way downloads the trail it follows, and one picked meanwhile", async ({ page, context }) => {
  await serveMap(context);
  await atTheTrail(page, context);
  await page.goto("/privacy");
  await page.evaluate(() => localStorage.setItem("ta-downloads-auto", "off"));
  await page.goto(recordUrl);
  await startRecording(page).click();
  await isRecording(page);
  expect(await listed(page)).toEqual([]);

  await page.evaluate(() => localStorage.setItem("ta-downloads-auto", "on"));
  await page.goto("/record"); // as from the Recording link in the header
  await isRecording(page);
  await expect.poll(() => listed(page), { timeout: 30_000 }).toMatchObject([{ osmId: OSM_ID, state: "ready" }]);
  await page.goto(`/record?trail=${ACT_SLUG}`);
  await isRecording(page);
  await expect.poll(async () => (await listed(page)).map((d) => d.state), { timeout: 30_000 }).toEqual(["ready", "ready"]);

  // Another tab, where only one recording can run at a time.
  await page.evaluate(async (osmId) => {
    await new Promise<void>((done) => {
      const open = indexedDB.open("trailaroo-offline");
      open.onsuccess = () => { const tx = open.result.transaction("downloads", "readwrite"); tx.objectStore("downloads").delete(osmId); tx.oncomplete = () => { open.result.close(); done(); }; };
    });
    localStorage.removeItem("ta-downloads");
  }, OSM_ID);
  const tab = await context.newPage();
  await tab.goto(recordUrl);
  await expect(tab.getByRole("heading", { name: "Recording in another tab" })).toBeVisible();
  await expect.poll(async () => (await listed(tab)).map((d) => d.state), { timeout: 30_000 }).toEqual(["ready", "ready"]);
  await isRecording(page);
});

test("a download whose code can't load doesn't stop the record screen", async ({ page, context }) => {
  await serveMap(context);
  await failCode(context, 'trailaroo-downloads"', () => true);
  await atTheTrail(page, context);
  await page.goto(recordUrl);
  await expect(recordWords(page)).toHaveText(["Download didn't finish."], { timeout: 15_000 });
  await expect(recordBox(page).getByRole("button", { name: "Try again" })).toBeVisible();
  await startRecording(page).click();
  await isRecording(page);
  await context.unrouteAll({ behavior: "ignoreErrors" }); // the recording's own code may still be on its way
});

/** What the row says in each state, with signal and without: `needs` is whether it says the map needs signal. */
const RECORD_STATES: { name: string; entry?: object; percent?: number; online: [lines: string[], needs: boolean]; offline: [lines: string[], needs: boolean] }[] = [
  { name: "not downloaded", online: [[], true], offline: [[], true] },
  { name: "waiting", entry: { state: "waiting" }, online: [["Waiting to download"], false], offline: [["Waiting to download"], true] },
  { name: "downloading", entry: { state: "downloading" }, percent: 40, online: [["Downloading, 40%"], false], offline: [["Downloading, 40%"], true] },
  { name: "failed", entry: { state: "failed" }, online: [["Download didn't finish."], false], offline: [["Download didn't finish."], true] },
  { name: "no room", entry: { state: "no-room" }, online: [["Not enough room on this phone"], false], offline: [["Not enough room on this phone"], true] },
  { name: "ready", entry: { state: "ready", bytes: 6_400_000 }, online: [["Works offline"], false], offline: [["Works offline"], false] },
  { name: "newer map", entry: { state: "newer-map", bytes: 6_400_000 }, online: [["Works offline. Newer map available:"], false], offline: [["Works offline"], false] },
  { name: "updating", entry: { state: "updating", bytes: 6_400_000 }, percent: 40, online: [["Works offline", "Updating, 40%"], false], offline: [["Works offline", "Updating, 40%"], false] },
  { name: "pieces missing", entry: { state: "broken" }, online: [["Needs downloading again"], false], offline: [["Needs downloading again"], true] },
];

/** The words and controls before recording that reach outside their button, chip or the screen's own margins. */
const spills = (page: Page) =>
  page.locator(".ready").evaluate((ready) => {
    const out: string[] = [];
    const outside = (r: DOMRect, box: DOMRect) => r.left < box.left - 1 || r.right > box.right + 1;
    const all = document.createTreeWalker(ready, NodeFilter.SHOW_TEXT);
    for (let node = all.nextNode(); node; node = all.nextNode()) {
      const parent = node.parentElement;
      if (!node.textContent?.trim() || !parent || parent.closest(".visually-hidden")) continue;
      const range = document.createRange();
      range.selectNodeContents(node);
      const control = parent.closest(".btn, .chip");
      const box = (control ?? ready).getBoundingClientRect();
      if ([...range.getClientRects()].some((r) => outside(r, box) || (control && (r.top < box.top || r.bottom > box.bottom)))) out.push(node.textContent);
    }
    for (const e of ready.querySelectorAll(".btn, .chip, .notice, .row, .switch")) if (outside(e.getBoundingClientRect(), ready.getBoundingClientRect())) out.push(`${e.className}: ${e.textContent}`);
    return out;
  });

test("nothing before recording is cut off with large text: ready, starting, no trail and another tab recording", async ({ page, context }) => {
  await serveMap(context);
  await autoOff(page);
  await atTheTrail(page, context);
  const check = async (what: string) => {
    for (const [width, percent] of [[320, 200], [320, 150], [360, 200], [375, 200], [390, 200]] as const) {
      await page.setViewportSize({ width, height: 720 });
      await page.evaluate((p) => { document.documentElement.style.fontSize = `${p}%`; }, percent);
      expect.soft(await spills(page), `${what} at ${width} px, ${percent}%`).toEqual([]);
    }
  };
  // Pressed before any resizing: a phone stays zoomed in after it, and taps then land elsewhere.
  await page.goto(recordUrl);
  await expect(startRecording(page)).toBeEnabled();
  await page.evaluate(() => { navigator.locks.request = () => new Promise(() => {}); }); // so it stays starting
  await startRecording(page).click();
  await expect(page.getByRole("button", { name: "Starting…" })).toBeVisible();
  await check("starting");
  await page.goto(recordUrl);
  await expect(startRecording(page)).toBeEnabled();
  await expect(recordBox(page).getByRole("button", { name: "Download" })).toBeVisible();
  await check("ready");
  await page.goto("/record?trail=no-such-trail");
  await expect(page.getByRole("button", { name: "Try again" })).toBeVisible();
  await check("no trail");
  const other = await context.newPage();
  await other.goto("/record");
  await startRecording(other).click();
  await isRecording(other);
  await page.goto("/record");
  await expect(page.getByRole("button", { name: "Check again" })).toBeVisible();
  await check("another tab");
});

test("a trail that's downloaded says so when the browser's small storage is full", async ({ page, context }) => {
  await serveMap(context);
  await autoOff(page);
  await page.goto(recordUrl);
  await setList(page, { state: "ready", bytes: 6_400_000 });
  await page.addInitScript(() => { Storage.prototype.setItem = () => { throw new DOMException("full", "QuotaExceededError"); }; });
  await page.reload();
  await expect(page.locator(".ready .row", { hasText: "Map" })).toContainText("Works offline");
  await expect(page.getByText("The map needs a connection.")).toHaveCount(0);
});

test("the record screen's words in every state, with signal and without, at 320 px with text twice the size", async ({ page, context }) => {
  await serveMap(context);
  await autoOff(page);
  await page.setViewportSize({ width: 320, height: 720 });
  for (const { name, entry, percent, online, offline } of RECORD_STATES) {
    await test.step(name, async () => {
      await page.goto(recordUrl);
      await page.addStyleTag({ content: "html { font-size: 200% }" });
      await expect(startRecording(page)).toBeEnabled();
      await page.waitForLoadState();
      await page.evaluate(() => new Promise((done) => requestIdleCallback(done)));
      if (entry) await setList(page, entry, percent);
      const check = async ([lines, needs]: [string[], boolean]) => {
        await expect(recordWords(page)).toHaveText(lines);
        await expect(needsSignal(page)).toHaveCount(needs ? 1 : 0);
        // 320, not innerWidth: on a phone that grows with what overflows.
        const cut = await page.locator(".ready > .rows").first().evaluate((rows) => [rows, ...rows.querySelectorAll("*:not(.visually-hidden)")].filter((e) => e.getBoundingClientRect().right > 320 || (e.scrollWidth > e.clientWidth && e.clientWidth > 0)).map((e) => e.outerHTML));
        expect(cut).toEqual([]);
        // "Change" isn't over the name.
        const over = await page.locator(".ready > .rows .row").first().evaluate((row) => {
          const end = row.querySelector(".end")?.getBoundingClientRect();
          const text = document.createRange();
          text.selectNodeContents(row.querySelector("strong") as Element);
          return [...text.getClientRects()].some((r) => end && r.right > end.left && r.bottom > end.top && r.top < end.bottom);
        });
        expect(over).toBe(false);
      };
      await check(online);
      await context.setOffline(true);
      await check(offline);
      await page.evaluate(() => localStorage.removeItem("ta-downloads"));
      await context.setOffline(false);
    });
  }
});

test.describe("on the record screen of a browser on an iPhone", () => {
  test.use({ userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.5 Mobile/15E148 Safari/604.1" });

  test("starting in Safari on an iPhone downloads with no guide", async ({ page, context }) => {
    await serveMap(context);
    await page.goto(recordUrl);
    await expect(recordWords(page)).toHaveText(["Works offline"], { timeout: 20_000 });
    await expect(page.getByText("Add to Home Screen first")).toHaveCount(0);
  });

  test("nor does its Download button show one", async ({ page, context }) => {
    await serveMap(context);
    await autoOff(page);
    await page.goto(recordUrl);
    await recordBox(page).getByRole("button", { name: "Download", exact: true }).click();
    await expect(recordWords(page)).toHaveText(["Works offline"], { timeout: 20_000 });
    await expect(page.getByText("Add to Home Screen first")).toHaveCount(0);
  });
});

// ---------- Saved, and the storage row on You ----------

const NAME = "Hermitage Foreshore Walk";
const ACT_NAME = "Uriarra Track";
const downloadsHere = (page: Page) => page.getByRole("region", { name: "Downloads", exact: true });
const rowOf = (page: Page, name: string) => downloadsHere(page).getByRole("listitem").filter({ hasText: name });
const rowWords = (page: Page, name: string) => rowOf(page, name).locator(".status-line");
const total = (page: Page) => downloadsHere(page).locator(".storage");
const elsewhere = (page: Page) => page.getByRole("region", { name: "Saved, not on this phone" });
const NONE_YET = "No downloads yet. Save a trail at home and it works with no signal.";
const pageViolations = (page: Page) => violationsIn(page, "main, dialog[open]");

/** The browser says a dialog closed a moment after it has: a press before that, faster than a person's, does nothing. */
const openAgain = (button: Locator, dialog: Locator) =>
  expect(async () => {
    await button.press("Enter");
    await expect(dialog).toBeVisible({ timeout: 500 });
  }).toPass();

/** Loads /saved with no signal, until it lands and the page knows there's none (see `openOffline`). */
async function openSavedOffline(page: Page, context: BrowserContext): Promise<void> {
  await context.setOffline(true);
  await expect(async () => {
    await page.evaluate(() => location.assign("/saved")).catch(() => {});
    await expect(page.getByRole("heading", { level: 1, name: "Saved" })).toBeVisible({ timeout: 2000 });
  }).toPass({ timeout: 15_000 });
  await knowsOffline(page, context);
}

/** Saves trails to the signed-in person's Favourites from somewhere else: this phone's app doesn't see it. */
async function saveElsewhere(page: Page, slugs: string[]): Promise<void> {
  for (const slug of slugs) {
    const res = await page.request.put(`/v1/me/favourites/${slug}`, { headers: { "Idempotency-Key": crypto.randomUUID(), origin: new URL(page.url()).origin } });
    expect(res.ok()).toBe(true);
  }
}
const SIX = [
  ["rg-menzies-walk-2784339", "RG Menzies Walk"],
  ["memorial-parks-walk-19639110", "Memorial Parks Walk"],
  ["black-mountain-summit-walk-11325858", "Black Mountain Summit Walk"],
  ["pilgrim-walk-2812858", "Pilgrim Walk"],
  ["forest-loop-walk-11325859", "Forest Loop Walk"],
  ["terra-fima-5333654", "Terra Fima"],
] as const;

type Row = { osmId: number; slug: string; name: string; state: string; bytes?: number; row?: object; entry?: object };
/** Puts downloads in the phone's database and the quick list, with /saved open and settled: nothing fetches or checks them. */
const putRows = (page: Page, rows: Row[], progress?: { osmId: number; percent: number }) =>
  page.evaluate(
    ({ rows, progress }) =>
      new Promise<void>((done, fail) => {
        const open = indexedDB.open("trailaroo-offline");
        open.onerror = () => fail(open.error);
        open.onsuccess = () => {
          const tx = open.result.transaction("downloads", "readwrite");
          tx.objectStore("downloads").clear();
          rows.forEach(({ osmId, slug, name, bytes, row }, i) => {
            const trail = { slug, name, lines: [[[149, -35], [149.01, -35]]], lengthM: 900, start: [149, -35] };
            const active = bytes ? { basemap: '"v1"', terrain: '"v1"', tiles: [], files: [], trail, bytes, at: Date.now() } : undefined;
            tx.objectStore("downloads").put({ osmId, slug, name, addedAt: 1000 - i, ...(active && { active }), ...row });
          });
          tx.oncomplete = () => {
            open.result.close();
            localStorage.setItem("ta-downloads", JSON.stringify({ all: rows.map(({ osmId, slug, state, bytes, entry }) => ({ osmId, slug, state, bytes, ...entry })), progress }));
            window.dispatchEvent(new Event("trailaroo:downloads"));
            done();
          };
        };
      }),
    { rows, progress },
  );
/** /saved with nothing downloaded, once it has had its look. */
async function openSavedSettled(page: Page): Promise<void> {
  await page.goto("/saved");
  await expect(downloadsHere(page)).toContainText(NONE_YET);
  await page.waitForLoadState();
  await page.evaluate(() => new Promise((done) => requestIdleCallback(done)));
  await page.waitForTimeout(300);
}

test("Saved opens in flight mode, signed out and never visited", async ({ page, context }) => {
  await serveMap(context);
  await downloadHere(page);
  await openSavedOffline(page, context);
  await expect(rowWords(page, NAME)).toHaveText([READY]);
  await expect(page.getByText("You're offline. Favourites and your lists show when you have signal.")).toBeVisible();
  await expect(page.getByRole("main").getByRole("button", { name: "Sign in" })).toHaveCount(0);
  await expect(page.getByRole("link", { name: /^Downloads/ })).toContainText(/1 trail, \d+(\.\d)?\sMB/);
  await expect(total(page)).toContainText(/^\d+(\.\d)?\sMB of \d+(\.\d)?\s(GB|MB) this browser lets us use/);
  await expect(elsewhere(page)).toHaveCount(0);
  expect(await pageViolations(page)).toEqual([]);

  // The trail opens from here.
  await expect(async () => {
    await rowOf(page, NAME).getByRole("link", { name: NAME }).click({ timeout: 2000 });
    await expect(heading(page)).toBeVisible({ timeout: 12_000 });
  }).toPass({ timeout: 30_000 });
});

test("delete, and delete all, which asks first", async ({ page, context }) => {
  await serveMap(context);
  await downloadHere(page);
  await downloadHere(page, `/trails/${ACT_SLUG}`);
  await page.goto("/saved");
  await expect(rowWords(page, NAME)).toHaveText([READY]);
  await expect(rowWords(page, ACT_NAME)).toHaveText([READY]);
  // What the two share is counted once in the total, and said to be.
  const mb = (text: string | null) => Number(/([\d.]+)\sMB/.exec(text ?? "")?.[1]);
  await expect(total(page)).toContainText(/\d\sMB of/);
  const each = [mb(await rowWords(page, NAME).textContent()), mb(await rowWords(page, ACT_NAME).textContent())];
  const all = mb(await total(page).textContent());
  expect(all).toBeLessThan((each[0] ?? 0) + (each[1] ?? 0) - 1);
  expect(all).toBeGreaterThanOrEqual(Math.max(...each) - 0.1);
  await expect(total(page)).toContainText("Trails share some map files. The total counts shared files once, so it can be less than the sizes added up.");

  // One goes without asking: focus moves to the next one's button, and it's read out.
  await page.getByRole("button", { name: `Delete ${ACT_NAME} download` }).press("Enter");
  await expect(rowOf(page, ACT_NAME)).toHaveCount(0);
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(page.getByRole("button", { name: `Delete ${NAME} download` })).toBeFocused();
  await expect(downloadsHere(page).getByRole("status").filter({ hasText: `${ACT_NAME}: Download deleted` })).toBeAttached();
  await expect(rowWords(page, NAME)).toHaveText([READY]);
  await expect(total(page)).not.toContainText("share some map files"); // there's nothing to share now

  const deleteAll = downloadsHere(page).getByRole("button", { name: "Delete all" });
  await deleteAll.press("Enter");
  const ask = page.getByRole("dialog", { name: "Delete all downloads?" });
  await expect(ask).toContainText("These trails won't work offline on this phone any more. Your lists and recorded hikes stay.");
  expect(await pageViolations(page)).toEqual([]);
  await ask.getByRole("button", { name: "Keep them" }).press("Enter");
  await expect(ask).toBeHidden();
  await expect(deleteAll).toBeFocused();
  await expect(rowOf(page, NAME)).toHaveCount(1);
  await openAgain(deleteAll, ask);
  await ask.getByRole("button", { name: "Delete all" }).press("Enter");
  await expect(downloadsHere(page)).toContainText(NONE_YET);
  await expect(downloadsHere(page).getByRole("heading", { name: "Downloads" })).toBeFocused();
  await expect(downloadsHere(page).getByRole("status").filter({ hasText: "Downloads deleted" })).toBeAttached();
  await expect(page.getByRole("link", { name: /^Downloads/ })).toContainText("None yet");
  await expect.poll(() => stored(page)).toEqual({ downloads: 0, tiles: 0 });
});

test("the total goes down once a deleted download's files are cleared, even if that has to wait", async ({ page, context }) => {
  await serveMap(context);
  await downloadHere(page);
  await downloadHere(page, `/trails/${ACT_SLUG}`);
  await page.goto("/saved");
  await expect(total(page)).toContainText(/\d\sMB of/);
  const size = () => total(page).locator("strong").textContent();
  const both = await size();
  await page.evaluate(() => new Promise<void>((held) => void navigator.locks.request("trailaroo-downloads", () => new Promise<void>((go) => { Object.assign(window, { go }); held(); })))); // as another tab's download does
  await page.getByRole("button", { name: `Delete ${ACT_NAME} download` }).click();
  await expect(rowOf(page, ACT_NAME)).toHaveCount(0);
  await expect(total(page)).not.toContainText("share some map files");
  await page.waitForTimeout(1500); // it's added up again, with the files still there
  expect(await size()).toBe(both);
  await page.evaluate(() => (window as unknown as { go: () => void }).go());
  await expect.poll(async () => `Works offline, ${await size()}`).toBe(await rowWords(page, NAME).textContent());
});

test("the total is added up once the list has settled, not at each change", async ({ page, context }) => {
  await serveMap(context);
  // Each adding up asks this once, and nothing else does.
  await page.addInitScript(() => {
    const real = StorageManager.prototype.persisted;
    StorageManager.prototype.persisted = function () {
      Object.assign(window, { sums: ((window as unknown as { sums?: number }).sums ?? 0) + 1 });
      return real.call(this);
    };
  });
  const sums = () => page.evaluate(() => (window as unknown as { sums: number }).sums);
  await downloadHere(page);
  await page.goto("/saved");
  await expect(total(page)).toContainText(/\d\sMB of/);
  await page.waitForTimeout(1500); // the look that opening Saved takes is over
  const before = await sums();
  await page.evaluate(async () => {
    for (let i = 0; i < 10; i++) {
      window.dispatchEvent(new Event("trailaroo:downloads"));
      await new Promise((next) => setTimeout(next, 100));
    }
  });
  await expect.poll(async () => (await sums()) - before).toBe(1);
  await page.waitForTimeout(1500);
  expect((await sums()) - before).toBe(1);
  await expect.poll(async () => `Works offline, ${await total(page).locator("strong").textContent()}`).toBe(await rowWords(page, NAME).textContent());
});

test("while the first total is still being added up, changes to the list don't start more, and it still shows", async ({ page, context }) => {
  await serveMap(context);
  await downloadHere(page);
  // Each adding up asks this once, and nothing else does. None gets its answer until `go`.
  await page.addInitScript(() => {
    const real = StorageManager.prototype.persisted;
    const w = window as unknown as { sums: number; go: () => void };
    w.sums = 0;
    const held = new Promise<void>((go) => { w.go = go; });
    StorageManager.prototype.persisted = function () {
      w.sums++;
      return held.then(() => real.call(this));
    };
  });
  await page.goto("/saved");
  await expect(rowWords(page, NAME)).toHaveText([READY]);
  await page.waitForTimeout(1500); // the look that opening Saved takes is over
  const { more, shown } = await page.evaluate(async () => {
    const w = window as unknown as { sums: number; go: () => void };
    const change = async () => {
      window.dispatchEvent(new Event("trailaroo:downloads"));
      await new Promise((next) => setTimeout(next, 100));
    };
    const before = w.sums;
    for (let i = 0; i < 10; i++) await change();
    const more = w.sums - before;
    w.go();
    const has = () => /\d\sMB of/.test(document.querySelector("#downloads .storage")?.textContent ?? "");
    for (let i = 0; i < 30 && !has(); i++) await change(); // the list never settles
    return { more, shown: has() };
  });
  expect(more).toBe(0);
  expect(shown).toBe(true);
});

test("deleting a download keeps the trail in the person's lists", async ({ page, context }) => {
  await serveMap(context);
  await signInByEmail(page, newEmail("dl-keep"));
  await saveElsewhere(page, [FIXTURE_SLUG]);
  await downloadHere(page);
  await page.goto("/saved");
  await expect(rowWords(page, NAME)).toHaveText([READY]);
  await expect(elsewhere(page)).toHaveCount(0);
  await page.getByRole("button", { name: `Delete ${NAME} download` }).click();
  await expect(elsewhere(page).getByRole("button", { name: `Download ${NAME}` })).toBeVisible();
  expect(await savedOnServer(page)).toEqual([FIXTURE_SLUG]);
});

test("Update brings the newer map", async ({ page, context }) => {
  const map = await serveMap(context);
  await downloadHere(page);
  await change(page, "make it old");
  map.set({ etag: '"v2"' });
  await page.goto("/saved");
  await expect(rowWords(page, NAME)).toHaveText(["Works offline. Newer map available:"], { timeout: 15_000 });
  await expect(rowOf(page, NAME).locator(".meta.num")).toHaveText(/^\d+(\.\d)?\sMB$/);
  const updateAll = downloadsHere(page).getByRole("button", { name: "Update all" });
  await expect(updateAll).toHaveCount(0); // only one waits
  const update = page.getByRole("button", { name: `Update ${NAME}` });
  await context.setOffline(true);
  await expect(rowWords(page, NAME)).toHaveText(["Works offline"]);
  await expect(update).toHaveCount(0);
  await context.setOffline(false);
  await update.press("Enter");
  await expect(rowOf(page, NAME).getByRole("status")).toBeFocused();
  await expect(rowWords(page, NAME)).toHaveText([READY], { timeout: 20_000 });
  await expect(rowOf(page, NAME).getByRole("status")).toHaveText(`${NAME}: Works offline`);
});

test("Update all is there when two or more wait, and updates them all", async ({ page, context }) => {
  const map = await serveMap(context);
  await downloadHere(page);
  await downloadHere(page, `/trails/${ACT_SLUG}`);
  await change(page, "make it old");
  map.set({ etag: '"v2"' });
  await page.goto("/saved");
  for (const name of [NAME, ACT_NAME]) await expect(rowWords(page, name)).toHaveText(["Works offline. Newer map available:"], { timeout: 15_000 });
  const updateAll = downloadsHere(page).getByRole("button", { name: "Update all" });
  await context.setOffline(true);
  await expect(updateAll).toHaveCount(0);
  await context.setOffline(false);
  await updateAll.press("Enter");
  await expect(updateAll).toHaveCount(0);
  await expect(downloadsHere(page).getByRole("heading", { name: "Downloads" })).toBeFocused();
  for (const name of [NAME, ACT_NAME]) await expect(rowWords(page, name)).toHaveText([READY], { timeout: 20_000 });
  await expect(updateAll).toHaveCount(0);
});

test("trails saved elsewhere are offered", async ({ page, context }) => {
  await serveMap(context);
  await signInByEmail(page, newEmail("dl-elsewhere"));
  await saveElsewhere(page, SIX.map(([slug]) => slug));
  await page.goto("/saved");
  const rows = elsewhere(page).getByRole("listitem");
  await expect(rows).toHaveCount(5);
  await expect(downloadsHere(page)).toContainText(NONE_YET);
  expect(await pageViolations(page)).toEqual([]);
  await elsewhere(page).getByRole("button", { name: "Show all" }).press("Enter");
  await expect(rows).toHaveCount(6);
  await expect(rows.nth(5)).toBeFocused();
  for (const [, name] of SIX) await expect(rows.filter({ hasText: name })).toHaveCount(1);

  // One by itself: it moves to the downloads, and focus to the next one here.
  const [first = ""] = await rows.getByRole("strong").allTextContents();
  const next = await rows.nth(1).getByRole("button").getAttribute("aria-label");
  await page.getByRole("button", { name: `Download ${first}`, exact: true }).press("Enter");
  await expect(rows).toHaveCount(5);
  await expect(page.getByRole("button", { name: next ?? "", exact: true })).toBeFocused();
  await expect(downloadsHere(page).getByRole("status").filter({ hasText: `${first}: Waiting to download` })).toBeAttached();
  await expect(rowWords(page, first)).toHaveText([READY], { timeout: 20_000 });

  // The rest, one at a time.
  await page.evaluate(() => {
    const most: number[] = [];
    Object.assign(window, { most });
    const count = () => most.push((JSON.parse(localStorage.getItem("ta-downloads") ?? "{}").all ?? []).filter((e: { state: string }) => e.state === "downloading").length);
    window.addEventListener("trailaroo:downloads", count);
  });
  await elsewhere(page).getByRole("button", { name: "Download all" }).press("Enter");
  await expect(elsewhere(page)).toHaveCount(0);
  await expect(downloadsHere(page).getByRole("heading", { name: "Downloads" })).toBeFocused();
  for (const [, name] of SIX) await expect(rowWords(page, name)).toHaveText([READY], { timeout: 60_000 });
  expect(await page.evaluate(() => Math.max(...(window as unknown as { most: number[] }).most))).toBe(1);
});

test("storage is only called protected when the browser agreed", async ({ page, context }) => {
  await serveMap(context);
  await page.addInitScript(() => { navigator.storage.persisted = async () => localStorage.getItem("e2e-protected") === "yes"; });
  await downloadHere(page);
  await page.goto("/saved");
  await expect(total(page)).toContainText("this browser lets us use");
  await expect(total(page)).not.toContainText("protected");
  await page.evaluate(() => localStorage.setItem("e2e-protected", "yes"));
  await page.reload();
  await expect(total(page)).toContainText("Storage is protected, so your phone won't clear it to free space.");
});

const LIST: (Row & { online: string[]; offline?: string[]; offers?: string; size?: string })[] = [
  { osmId: 1, slug: "ready-walk-1", name: "Ready Walk", state: "ready", bytes: 6_400_000, online: ["Works offline, 6.4 MB"] },
  { osmId: 2, slug: "newer-walk-2", name: "Newer Walk", state: "newer-map", bytes: 9_200_000, row: { newerMap: true }, online: ["Works offline. Newer map available:"], offline: ["Works offline"], offers: "Update Newer Walk", size: "9.2 MB" },
  { osmId: 3, slug: "updating-walk-3", name: "Updating Walk", state: "updating", bytes: 8_400_000, row: { newerMap: true }, online: ["Works offline", "Updating, 40%"], size: "8.4 MB" },
  { osmId: 4, slug: "waiting-walk-4", name: "Waiting Walk", state: "waiting", online: ["Waiting to download"] },
  { osmId: 5, slug: "paused-walk-5", name: "Paused Walk", state: "paused", row: { stop: "paused" }, online: ["Paused. Carries on when you have signal"] },
  { osmId: 6, slug: "failed-walk-6", name: "Failed Walk", state: "failed", row: { stop: "failed" }, online: ["Download didn't finish."], offers: "Try again: Failed Walk" },
  { osmId: 7, slug: "full-walk-7", name: "Full Walk", state: "no-room", row: { stop: "no-room" }, online: ["Not enough room on this phone"], offers: "Download Full Walk" },
  { osmId: 8, slug: "broken-walk-8", name: "Broken Walk", state: "broken", bytes: 5_000_000, row: { broken: true }, online: ["Needs downloading again"], offers: "Download Broken Walk" },
  { osmId: 9, slug: "gone-walk-9", name: "Gone Walk", state: "broken", bytes: 5_000_000, row: { broken: true, unlisted: true }, entry: { unlisted: true }, online: ["Parts of this download are missing, and the trail is no longer listed, so it can't be downloaded again."] },
  { osmId: 10, slug: "tight-walk-10", name: "Tight Walk", state: "newer-map", bytes: 9_200_000, row: { newerMap: true, stop: "no-room" }, entry: { stopped: "no-room" }, online: ["Works offline. Newer map available:", "Not enough room on this phone"], offline: ["Works offline"], offers: "Update Tight Walk", size: "9.2 MB" },
];

test("the list in every state, with signal and without", async ({ page, context }) => {
  await serveMap(context);
  await openSavedSettled(page);
  await putRows(page, LIST, { osmId: 3, percent: 40 });
  const check = async (online: boolean) => {
    for (const { name, size, offers, ...is } of LIST) {
      await expect(rowWords(page, name)).toHaveText(online ? is.online : (is.offline ?? is.online));
      await expect(rowOf(page, name).locator(".meta.num")).toHaveText(size ? [size] : []);
      const labels = await rowOf(page, name).getByRole("button").evaluateAll((all) => all.map((b) => b.getAttribute("aria-label")));
      const update = offers?.startsWith("Update");
      expect(labels).toEqual([...(offers && (online || !update) ? [offers] : []), `Delete ${name} download`]);
    }
  };
  await check(true);
  await expect(page.getByRole("link", { name: /^Downloads/ })).toContainText("10 trails");
  expect(await pageViolations(page)).toEqual([]);
  await context.setOffline(true);
  await check(false);
  expect(await pageViolations(page)).toEqual([]);

  // Only the number moves while it runs.
  await putRows(page, LIST, { osmId: 3, percent: 75 });
  await expect(rowWords(page, "Updating Walk")).toHaveText(["Works offline", "Updating, 75%"]);
});

test("the list follows a download while it runs, and a trail whose name isn't known yet has one", async ({ page, context }) => {
  const map = await serveMap(context);
  let go = () => {};
  const held = new Promise<void>((done) => { go = done; });
  await openSavedSettled(page);
  await context.route(`**/v1/trails/${FIXTURE_SLUG}`, async (route) => { await held; await route.fallback(); });
  await page.addScriptTag({ content: code });
  await page.evaluate((slug) => void (window as unknown as WithDownloader).downloader.downloads.add(slug), FIXTURE_SLUG);
  await expect(rowWords(page, NAME)).toHaveText(["Downloading, 0%"]);
  map.set({ failAfter: 12 });
  go();
  await expect(rowWords(page, NAME)).toHaveText(["Paused. Carries on when you have signal"], { timeout: 15_000 });
  await expect(rowOf(page, NAME).getByRole("status")).toHaveText(`${NAME}: Paused. Carries on when you have signal`);
  map.set({});
  await context.setOffline(false);
  await expect(rowWords(page, NAME)).toHaveText([READY], { timeout: 20_000 });
  await expect(rowOf(page, NAME).getByRole("status")).toHaveText(`${NAME}: Works offline`);
});

test("a phone database that's slow, or can't be read, is said to be, never shown as empty", async ({ page, context }) => {
  await serveMap(context);
  await downloadHere(page);
  await page.addInitScript(() => {
    const open = IDBFactory.prototype.open;
    IDBFactory.prototype.open = function (name: string, version?: number) {
      const how = sessionStorage.getItem("e2e-db");
      if (name !== "trailaroo-offline" || !how) return open.call(this, name, version);
      if (how === "broken") throw new DOMException("no", "UnknownError");
      const late = open.call(this, "e2e-other");
      const real = new Promise<void>((go) => Object.assign(window, { go }));
      const request = new EventTarget() as IDBOpenDBRequest; // answers only when `go` is called
      void real.then(() => {
        const r = open.call(this, name, version);
        r.onsuccess = () => {
          Object.defineProperty(request, "result", { value: r.result });
          request.onsuccess?.(Object.assign(new Event("success"), {}) as Event);
        };
      });
      void late;
      return request;
    };
  });
  await page.evaluate(() => sessionStorage.setItem("e2e-db", "slow"));
  await page.goto("/saved");
  await expect(downloadsHere(page)).toContainText("Loading your downloads…");
  await expect(downloadsHere(page)).toContainText("Your downloads are taking a while to load. They'll show here.", { timeout: 10_000 });
  await expect(downloadsHere(page)).not.toContainText(NONE_YET);
  expect(await pageViolations(page)).toEqual([]);
  await page.evaluate(() => (window as unknown as { go: () => void }).go());
  await expect(rowWords(page, NAME)).toHaveText([READY]);
  await expect(downloadsHere(page)).not.toContainText("taking a while");

  await page.evaluate(() => sessionStorage.setItem("e2e-db", "broken"));
  await page.reload();
  await expect(downloadsHere(page)).toContainText("Couldn't read the downloads on this phone. Close the app and open it again.");
  await expect(downloadsHere(page)).not.toContainText(NONE_YET);
  await expect(page.getByRole("link", { name: /^Downloads/ })).not.toContainText("None yet");
});

for (const [where, url, none] of [["Saved", "/saved", NONE_YET], ["You", "/you", "None yet"]] as const) {
  test(`${where} stops saying there are no downloads once the phone can't be read, until it can`, async ({ page }) => {
    await page.goto(url);
    const main = page.locator("main");
    await expect(main).toContainText(none);
    // Another tab adds one, and this tab's look at the database fails.
    await page.evaluate(() => {
      const { getAll } = IDBObjectStore.prototype;
      IDBObjectStore.prototype.getAll = () => { throw new DOMException("no", "UnknownError"); };
      Object.assign(window, { mend: () => { IDBObjectStore.prototype.getAll = getAll; } });
    });
    await setList(page, { state: "waiting" });
    await expect(main).toContainText("Couldn't read the downloads on this phone. Close the app and open it again.");
    await expect(main).not.toContainText(none);
    await expect(main).not.toContainText("None yet"); // nor in the link at the top of Saved
    await page.evaluate(() => (window as unknown as { mend: () => void }).mend());
    await setList(page, { state: "paused" });
    await expect(main).toContainText(none);
    await expect(main).not.toContainText("Couldn't read the downloads");
  });
}

test("lists that can't be loaded say so, and load on Try again", async ({ page, context }) => {
  await serveMap(context);
  await signInByEmail(page, newEmail("dl-lists"));
  await saveElsewhere(page, [FIXTURE_SLUG]);
  let answer: "server" | "network" | undefined = "server";
  await context.route("**/v1/me/lists", (route) => (answer === "server" ? route.fulfill({ status: 503 }) : answer ? route.abort("internetdisconnected") : route.fallback()));
  await page.goto("/saved");
  const failed = page.getByText("Couldn't load your lists.");
  await expect(failed).toBeVisible();
  await expect(elsewhere(page)).toHaveCount(0);
  expect(await pageViolations(page)).toEqual([]);
  // The browser says it has signal, and the request can't get out: not "You're offline", and it can be asked again.
  answer = "network";
  const again = page.getByRole("button", { name: "Try again", exact: true });
  await again.press("Enter");
  const unreachable = page.getByText("Couldn't connect. Your lists show when you have signal.");
  await expect(unreachable).toBeVisible();
  await expect(failed).toHaveCount(0);
  await expect(page.getByText("You're offline.")).toHaveCount(0);
  await expect(again).toBeFocused();
  expect(await pageViolations(page)).toEqual([]);
  answer = undefined;
  await again.press("Enter");
  await expect(page.getByRole("link", { name: /^Favourites/ })).toBeVisible();
  await expect(unreachable).toHaveCount(0);
  await expect(page.locator("body")).not.toBeFocused();
  await expect(elsewhere(page)).toContainText(NAME);
});

/** Marks what's there to read things out. Words that come with a new element often aren't read. */
const markStatuses = (page: Page) => page.evaluate(() => { for (const el of document.querySelectorAll("[role=status]")) el.setAttribute("data-was-here", ""); });
const wereHere = (page: Page, words: string) => page.locator("[role=status][data-was-here]").filter({ hasText: words });

test("what couldn't be loaded in Saved is said where something was already listening", async ({ page, context }) => {
  await serveMap(context);
  await signInByEmail(page, newEmail("dl-heard"));
  await saveElsewhere(page, [FIXTURE_SLUG]);
  const go: (() => void)[] = [];
  const hold = (url: string) => context.route(url, async (route) => { await new Promise<void>((done) => go.push(done)); await route.fulfill({ status: 503 }); });
  await hold("**/v1/me/lists");
  await page.goto("/saved");
  await expect(page.getByText("Loading your lists…")).toBeVisible();
  await expect(downloadsHere(page)).toContainText(NONE_YET);
  await markStatuses(page);
  await expect.poll(() => go.length).toBe(1);
  go.pop()?.();
  await expect(wereHere(page, "Couldn't load your lists.")).toBeVisible();

  await context.unroute("**/v1/me/lists");
  await hold("**/v1/me/saved");
  await page.getByRole("button", { name: "Try again", exact: true }).click();
  await expect.poll(() => go.length).toBe(1);
  await markStatuses(page);
  go.pop()?.();
  await expect(wereHere(page, "Couldn't load your saved trails.")).toBeVisible();
  expect(await pageViolations(page)).toEqual([]);
});

test("a slow answer about the lists never replaces a newer one", async ({ page, context }) => {
  await signInByEmail(page, newEmail("dl-late"));
  let go = () => {};
  const held = new Promise<void>((done) => { go = done; });
  let asked = 0;
  let has = () => {};
  const answered = new Promise<void>((done) => { has = done; });
  await context.route("**/v1/me/lists", async (route) => {
    if (++asked > 1) return route.fallback();
    const old = await route.fetch();
    has();
    await held;
    await route.fulfill({ response: old });
  });
  await page.goto("/saved");
  await answered; // from before the next save
  await saveElsewhere(page, [FIXTURE_SLUG]);
  await comeBack(page);
  const favs = page.getByRole("link", { name: /^Favourites/ });
  await expect(favs).toContainText("1 trail");
  const late = page.waitForResponse("**/v1/me/lists");
  go();
  await (await late).finished();
  await settle(page);
  await expect(favs).toContainText("1 trail");
});

test("when the code for the downloads can't load, Saved says so after a while and offers to try again", async ({ page, context }) => {
  let lost = true;
  await failCode(context, "auto-dl", () => lost);
  await page.goto("/saved");
  await expect(downloadsHere(page)).toContainText("Loading your downloads…");
  const again = downloadsHere(page).getByRole("button", { name: "Try again" });
  const words = downloadsHere(page).getByRole("status");
  await expect(again).toBeVisible({ timeout: 8000 });
  await expect(words).toHaveText("Your downloads are taking a while to load. They'll show here.");
  expect(await pageViolations(page)).toEqual([]);
  await again.press("Enter");
  await expect(words).toHaveText("Loading your downloads…");
  await expect(again).toBeFocused();
  await expect(words).toHaveText("Your downloads are taking a while to load. They'll show here.", { timeout: 8000 });
  lost = false;
  await again.press("Enter");
  await expect(downloadsHere(page)).toContainText(NONE_YET);
  await expect(page.locator("body")).not.toBeFocused();
  await context.unrouteAll({ behavior: "ignoreErrors" });
});

/** The app goes behind another and comes back. */
const comeBack = (page: Page) =>
  page.evaluate(() => {
    for (const state of ["hidden", "visible"]) {
      Object.defineProperty(document, "visibilityState", { configurable: true, value: state });
      document.dispatchEvent(new Event("visibilitychange"));
    }
  });

test("a lists request that can't get out never hides Update, and is asked again when the app comes back to the front", async ({ page, context }) => {
  await serveMap(context);
  await signInByEmail(page, newEmail("dl-front"));
  await saveElsewhere(page, [FIXTURE_SLUG]);
  let down = true;
  await context.route("**/v1/me/lists", (route) => (down ? route.abort("connectionreset") : route.fallback()));
  await openSavedSettled(page);
  await expect(page.getByText("Couldn't connect. Your lists show when you have signal.")).toBeVisible();
  await putRows(page, LIST.filter(({ state }) => state === "newer-map"));
  await expect(page.getByRole("button", { name: "Update Newer Walk" })).toBeVisible();
  await expect(downloadsHere(page).getByRole("button", { name: "Update all" })).toBeVisible();
  await comeBack(page);
  await expect(page.getByText("Couldn't connect. Your lists show when you have signal.")).toBeVisible(); // still down
  down = false;
  await comeBack(page);
  await expect(page.getByRole("link", { name: /^Favourites/ })).toBeVisible();
  await expect(elsewhere(page)).toContainText(NAME);
});

test("someone else signing in never sees the first person's trails, even if theirs can't be loaded", async ({ page, context }) => {
  await serveMap(context);
  await signInByEmail(page, newEmail("dl-first"));
  await saveElsewhere(page, [FIXTURE_SLUG]);
  await page.goto("/saved");
  await expect(elsewhere(page)).toContainText(NAME);
  await context.route("**/v1/me/saved", (route) => route.fulfill({ status: 503 }));
  // A slow phone: this page hears of the new session, and shows it, before the other tab has done anything more.
  let hear = () => {};
  let heard = new Promise<void>((done) => { hear = done; });
  await page.exposeFunction("heardSession", () => hear());
  await page.evaluate(() => window.addEventListener("storage", (e) => { if (e.key === "ta-session") (window as unknown as { heardSession: () => void }).heardSession(); }));
  const shown: { signedIn: boolean; words: string }[] = [];
  await context.route("**/e2e-heard", async (route) => {
    await heard;
    heard = new Promise<void>((done) => { hear = done; });
    await settle(page);
    const signedIn = (await context.cookies()).some((c) => c.name === "ta_signed_in");
    shown.push({ signedIn, words: (await elsewhere(page).count()) ? await elsewhere(page).innerText() : "" });
    await route.fulfill({ status: 200, body: "" });
  });
  const other = await context.newPage();
  await other.addInitScript(() => {
    const set = Storage.prototype.setItem;
    Storage.prototype.setItem = function (key, value) {
      set.call(this, key, value);
      if (key !== "ta-session") return;
      const wait = new XMLHttpRequest();
      wait.open("POST", "/e2e-heard", false); // holds this tab until it's answered
      wait.send();
    };
  });
  await other.goto("/you");
  await other.getByRole("button", { name: "Sign out" }).click();
  await expect(other.getByRole("button", { name: "Sign out" })).toHaveCount(0);
  await expect(elsewhere(page)).toHaveCount(0);
  await signInByEmail(other, newEmail("dl-second"));
  await expect(elsewhere(page)).toContainText("Couldn't load your saved trails.");
  await expect(elsewhere(page)).not.toContainText(NAME);
  expect(new Set(shown.map((s) => s.signedIn))).toEqual(new Set([false, true]));
  for (const { signedIn, words } of shown) expect(words).toEqual(signedIn ? expect.stringContaining("Couldn't load your saved trails.") : "");
});

test("a damaged download is said to be there, and Delete all frees its space", async ({ page, context }) => {
  await serveMap(context);
  await downloadHere(page);
  await downloadHere(page, `/trails/${ACT_SLUG}`);
  const damage = (all: boolean) =>
    page.evaluate((all) => new Promise<void>((done) => {
      const open = indexedDB.open("trailaroo-offline");
      open.onsuccess = () => {
        const tx = open.result.transaction("downloads", "readwrite");
        const rows = tx.objectStore("downloads").getAll();
        rows.onsuccess = () => { for (const row of all ? rows.result : rows.result.slice(0, 1)) tx.objectStore("downloads").put({ osmId: row.osmId, slug: 7 }); };
        tx.oncomplete = () => { open.result.close(); done(); };
      };
    }), all);
  /** Everything downloads keep on the phone. */
  const everything = () =>
    page.evaluate(async () => {
      const count = (store: string) => new Promise<number>((done) => {
        const open = indexedDB.open("trailaroo-offline");
        open.onsuccess = () => {
          const asked = open.result.transaction(store).objectStore(store).count();
          asked.onsuccess = () => { open.result.close(); done(asked.result); };
        };
      });
      const caches_ = await Promise.all(["offline-pages-v1", "offline-app-v1", "offline-map-v1"].map(async (name) => (await (await caches.open(name)).keys()).length));
      return { downloads: await count("downloads"), tiles: await count("tiles"), headers: await count("headers"), files: caches_.reduce((a, b) => a + b, 0) };
    });

  await damage(false); // Uriarra Track, the lower number
  await page.goto("/saved");
  await expect(rowWords(page, NAME)).toHaveText([READY]);
  await expect(downloadsHere(page)).toContainText("One download is damaged and can't be shown. Delete all clears it.");
  await expect(page.getByRole("link", { name: /^Downloads/ })).toContainText("2 trails");
  const { tiles } = await everything();
  await page.getByRole("button", { name: `Delete ${NAME} download` }).click();
  await expect(rowOf(page, NAME)).toHaveCount(0);
  await expect(downloadsHere(page)).toContainText("One download is damaged");
  await expect(downloadsHere(page)).not.toContainText(NONE_YET);
  await expect(total(page)).toContainText(/\d\sMB of/);
  expect((await everything()).tiles).toBe(tiles); // the damaged one may be using any of them
  expect(await pageViolations(page)).toEqual([]);
  await page.goto("/you");
  await expect(page.getByRole("link", { name: /^Offline storage/ })).toContainText(/\d\sMB in 1 download/);

  await downloadHere(page);
  await damage(true);
  await page.goto("/saved");
  await expect(downloadsHere(page)).toContainText("2 downloads are damaged and can't be shown. Delete all clears them.");
  await downloadsHere(page).getByRole("button", { name: "Delete all" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Delete all" }).click();
  await expect(downloadsHere(page)).toContainText(NONE_YET);
  await expect(downloadsHere(page)).not.toContainText("damaged");
  await expect.poll(everything).toEqual({ downloads: 0, tiles: 0, headers: 0, files: 0 });
});

test("Delete all in one tab clears what another says about damaged downloads, once that comes to the front", async ({ page, context }) => {
  await serveMap(context);
  await openSavedSettled(page);
  // Damaged ones aren't in the quick list, so deleting them doesn't change it.
  await putRows(page, [{ osmId: 1, slug: "odd-walk-1", name: "Odd Walk", state: "ready", row: { slug: 7 } }]);
  await page.evaluate(() => localStorage.setItem("ta-downloads", JSON.stringify({ all: [] })));
  const other = await context.newPage();
  for (const tab of [page, other]) {
    await tab.goto("/saved");
    await expect(downloadsHere(tab)).toContainText("One download is damaged");
    await expect(total(tab)).toContainText(/\d\sMB/);
  }
  await downloadsHere(page).getByRole("button", { name: "Delete all" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Delete all" }).click();
  await expect(downloadsHere(page)).toContainText(NONE_YET);
  await other.evaluate(() => document.dispatchEvent(new Event("visibilitychange"))); // a tab here is never hidden
  await expect(downloadsHere(other)).toContainText(NONE_YET);
  await expect(downloadsHere(other)).not.toContainText("damaged");
  await expect(total(other)).toHaveCount(0);
});

/** What a screen reader hears from Saved's downloads, in order. */
async function heardHere(page: Page): Promise<() => Promise<string[]>> {
  await page.evaluate(() => {
    const heard: string[] = [];
    Object.assign(window, { heard });
    new MutationObserver((all) => {
      const said = new Set(all.map(({ target }) => (target instanceof Element ? target : target.parentElement)?.closest(".downloads [role=status]")));
      for (const el of said) if (el?.textContent) heard.push(el.textContent.trim());
    }).observe(document.body, { childList: true, subtree: true, characterData: true });
  });
  return () => page.evaluate(() => (window as unknown as { heard: string[] }).heard);
}

test("Try again and Update in the list say each step once, and never the old failure, on a slow phone", async ({ page, context, browserName }) => {
  test.skip(browserName !== "chromium");
  const map = await serveMap(context);
  await context.route(`**/v1/trails/${FIXTURE_SLUG}`, (route) => route.fulfill({ status: 500 }));
  await openSavedSettled(page);
  await putRows(page, [{ osmId: OSM_ID, slug: FIXTURE_SLUG, name: NAME, state: "failed", row: { stop: "failed" } }]);
  await expect(rowWords(page, NAME)).toHaveText(["Download didn't finish."]);
  await context.unroute(`**/v1/trails/${FIXTURE_SLUG}`);
  const cpu = await context.newCDPSession(page);
  await cpu.send("Emulation.setCPUThrottlingRate", { rate: 4 });
  let heard = await heardHere(page);
  await page.getByRole("button", { name: `Try again: ${NAME}` }).press("Enter");
  await expect(rowWords(page, NAME)).toHaveText([READY], { timeout: 25_000 });
  await expect(rowOf(page, NAME).getByRole("status")).toHaveText(`${NAME}: Works offline`);
  expect(await heard()).toEqual(["Waiting to download", "Downloading", "Works offline"].map((words) => `${NAME}: ${words}`));

  // An update after one that failed.
  map.set({ etag: '"v2"' });
  await page.evaluate((osmId) => new Promise<void>((done) => {
    const open = indexedDB.open("trailaroo-offline");
    open.onsuccess = () => {
      const tx = open.result.transaction("downloads", "readwrite");
      const row = tx.objectStore("downloads").get(osmId);
      row.onsuccess = () => tx.objectStore("downloads").put({ ...row.result, newerMap: true, stop: "failed" });
      tx.oncomplete = () => {
        open.result.close();
        const { all } = JSON.parse(localStorage.getItem("ta-downloads") ?? "{}");
        localStorage.setItem("ta-downloads", JSON.stringify({ all: [{ ...all[0], state: "newer-map", stopped: "failed" }] }));
        window.dispatchEvent(new Event("trailaroo:downloads"));
        done();
      };
    };
  }), OSM_ID);
  await expect(rowWords(page, NAME)).toHaveText(["Works offline. Newer map available:", "Download didn't finish."]);
  heard = await heardHere(page);
  await page.getByRole("button", { name: `Update ${NAME}` }).press("Enter");
  await expect(rowWords(page, NAME)).toHaveText([READY], { timeout: 25_000 });
  expect(await heard()).toEqual(["Updating the map. It still works offline", "Works offline"].map((words) => `${NAME}: ${words}`));
});

test("Try again in the list that fails again says so, and doesn't stay at starting", async ({ page, context }) => {
  await serveMap(context);
  await openSavedSettled(page);
  await context.route(`**/v1/trails/${FIXTURE_SLUG}`, (route) => route.fulfill({ status: 500 }));
  await putRows(page, [{ osmId: OSM_ID, slug: FIXTURE_SLUG, name: NAME, state: "failed", row: { stop: "failed" } }]);
  const again = page.getByRole("button", { name: `Try again: ${NAME}` });
  await again.press("Enter");
  await expect(rowOf(page, NAME).getByRole("status")).toHaveText(`${NAME}: Download didn't finish`, { timeout: 20_000 });
  await expect(again).toBeVisible();
  // The start itself fails: it can't even be written down.
  await page.evaluate(() => { IDBObjectStore.prototype.put = () => { throw new DOMException("no", "UnknownError"); }; });
  await again.press("Enter");
  await expect(rowWords(page, NAME)).toHaveText(["Download didn't finish."]);
  await expect(again).toBeVisible();
});

test("Show all moves focus once, and nothing later takes it", async ({ page, context }) => {
  await serveMap(context);
  await signInByEmail(page, newEmail("dl-showall"));
  await saveElsewhere(page, SIX.map(([slug]) => slug));
  await openSavedSettled(page);
  await elsewhere(page).getByRole("button", { name: "Show all" }).press("Enter");
  await expect(elsewhere(page).getByRole("listitem").nth(5)).toBeFocused();
  await page.evaluate(() => (document.activeElement as HTMLElement).blur());
  await putRows(page, LIST.slice(0, 1));
  await expect(rowOf(page, "Ready Walk")).toBeVisible();
  await expect(page.locator("body")).toBeFocused();
});

test("Try again for the saved trails says it's asking, and that it failed again", async ({ page, context }) => {
  await serveMap(context);
  await signInByEmail(page, newEmail("dl-asking"));
  await saveElsewhere(page, [FIXTURE_SLUG]);
  let go = () => {};
  let held: Promise<void> | undefined;
  await context.route("**/v1/me/saved", async (route) => { await held; await route.fulfill({ status: 503 }); });
  await page.goto("/saved");
  const words = elsewhere(page).getByRole("status");
  await expect(words).toHaveText("Couldn't load your saved trails.");
  const heard = await heardHere(page);
  held = new Promise<void>((done) => { go = done; });
  const again = elsewhere(page).getByRole("button", { name: "Try again" });
  await again.press("Enter");
  await expect(words).toHaveText("Loading your saved trails…");
  await expect(again).toBeFocused();
  go();
  await expect(words).toHaveText("Couldn't load your saved trails.");
  await expect(again).toBeFocused();
  expect(await heard()).toEqual(["Loading your saved trails…", "Couldn't load your saved trails."]);
});

test("the same news is read out each time it happens", async ({ page, context }) => {
  await serveMap(context);
  await openSavedSettled(page);
  await putRows(page, LIST.slice(0, 1));
  await page.evaluate(() => { IDBObjectStore.prototype.delete = () => { throw new DOMException("no", "UnknownError"); }; });
  const heard = await heardHere(page);
  const remove = page.getByRole("button", { name: "Delete Ready Walk download" });
  const news = "Ready Walk: Couldn't delete the download. Try again.";
  await remove.press("Enter");
  await expect.poll(heard).toEqual([news]);
  await remove.press("Enter");
  await expect.poll(heard).toEqual([news, news]);
});

test("the group for trails saved elsewhere says when it can't be loaded, and goes with the signal", async ({ page, context }) => {
  await serveMap(context);
  await signInByEmail(page, newEmail("dl-group"));
  await saveElsewhere(page, [FIXTURE_SLUG]);
  let down = true;
  await context.route("**/v1/me/saved", (route) => (down ? route.fulfill({ status: 503 }) : route.fallback()));
  await page.goto("/saved");
  await expect(elsewhere(page)).toContainText("Couldn't load your saved trails.");
  down = false;
  await elsewhere(page).getByRole("button", { name: "Try again" }).press("Enter");
  await expect(elsewhere(page).getByRole("listitem")).toHaveCount(1);
  await expect(page.locator("body")).not.toBeFocused();
  await context.setOffline(true);
  await expect(elsewhere(page)).toHaveCount(0);
  await context.setOffline(false);
  await expect(elsewhere(page).getByRole("listitem")).toHaveCount(1);
});

test("a download that can't be deleted from Saved stays, and says so", async ({ page, context }) => {
  await serveMap(context);
  await downloadHere(page);
  await page.goto("/saved");
  await expect(rowWords(page, NAME)).toHaveText([READY]);
  await page.evaluate(() => {
    for (const how of ["delete", "clear"] as const) {
      const real = IDBObjectStore.prototype[how] as (...a: unknown[]) => IDBRequest;
      IDBObjectStore.prototype[how] = function (this: IDBObjectStore, ...a: unknown[]) {
        if (this.name === "downloads") throw new DOMException("no", "UnknownError");
        return real.apply(this, a);
      } as never;
    }
  });
  const remove = page.getByRole("button", { name: `Delete ${NAME} download` });
  await remove.press("Enter");
  await expect(rowWords(page, NAME)).toHaveText([READY, "Couldn't delete the download. Try again."]);
  await expect(remove).toBeFocused();
  await downloadsHere(page).getByRole("button", { name: "Delete all" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Delete all" }).click();
  await expect(downloadsHere(page).getByText("Couldn't delete the downloads. Try again.").first()).toBeVisible();
  await expect(rowOf(page, NAME)).toHaveCount(1);
});

test("with no signal, deleting from Saved asks first", async ({ page, context }) => {
  await serveMap(context);
  await downloadHere(page);
  await downloadHere(page, `/trails/${ACT_SLUG}`);
  await openSavedOffline(page, context);
  await expect(rowWords(page, ACT_NAME)).toHaveText([READY]);
  const remove = page.getByRole("button", { name: `Delete ${ACT_NAME} download` });
  const ask = question(page, ACT_NAME);
  for (const [how, no] of Object.entries(NO_DELETE)) {
    await test.step(how, async () => {
      await openAgain(remove, ask);
      await expect(ask).toContainText(CANT_UNDO);
      await no(ask);
      await expect(ask).toHaveCount(0);
      await expect(remove).toBeFocused();
      expect((await stored(page)).downloads).toBe(2);
    });
  }
  await openAgain(remove, ask);
  expect(await pageViolations(page)).toEqual([]);
  await ask.getByRole("button", { name: "Delete download" }).press("Enter");
  // As after one tap: the next row's button has focus, and it's read out.
  await expect(rowOf(page, ACT_NAME)).toHaveCount(0);
  await expect(ask).toHaveCount(0);
  await expect(page.getByRole("button", { name: `Delete ${NAME} download` })).toBeFocused();
  await expect(downloadsHere(page).getByRole("status").filter({ hasText: `${ACT_NAME}: Download deleted` })).toBeAttached();
  await expect(rowWords(page, NAME)).toHaveText([READY]);
  expect((await stored(page)).downloads).toBe(1);
});

test("the question in Saved stays when signal is back, and still deletes, once for a double tap", async ({ page, context, isMobile }) => {
  await serveMap(context);
  await downloadHere(page);
  await openSavedOffline(page, context);
  await page.getByRole("button", { name: `Delete ${NAME} download` }).click();
  await expect(question(page, NAME)).toBeVisible();
  await context.setOffline(false);
  await expect.poll(() => page.evaluate(() => navigator.onLine)).toBe(true);
  await expect(question(page, NAME)).toBeVisible();
  const heard = await heardHere(page);
  await doubleTap(page, context, question(page, NAME).getByRole("button", { name: "Delete download" }), isMobile);
  await expect(downloadsHere(page)).toContainText(NONE_YET);
  await expect(page.getByRole("dialog")).toHaveCount(0);
  expect(await heard()).toEqual([`${NAME}: Download deleted`]);
});

test("the question in Saved goes when the download is deleted in another tab", async ({ page, context }) => {
  await serveMap(context);
  await downloadHere(page);
  const removeThere = await anotherTab(context);
  await page.bringToFront();
  await openSavedOffline(page, context);
  await page.getByRole("button", { name: `Delete ${NAME} download` }).click();
  await expect(question(page, NAME)).toBeVisible();
  const heard = await heardHere(page);
  await removeThere();
  await expect(downloadsHere(page)).toContainText(NONE_YET);
  await expect(question(page, NAME)).toHaveCount(0);
  await expect(downloadsHere(page).getByRole("heading", { name: "Downloads" })).toBeFocused();
  expect(await heard()).toEqual([]);
});

const OFFLINE_ROWS: Row[] = [["ready", "Ready Walk"], ["newer-map", "Newer Walk"], ["updating", "Updating Walk"]].map(([state = "", name = ""], i) => ({ osmId: i + 1, slug: `offline-walk-${i + 1}`, name, state, bytes: 6_400_000 }));

for (const [what, selector, landed] of [["a trail's link", ".downloads .row a", "2 Updating Walk"], ["the automatic downloads switch", "#auto-dl", "2 auto-dl"]] as const) {
  test(`a double tap on the question in Saved deletes once, and doesn't press ${what} under it`, async ({ page, context, isMobile }) => {
    await openSavedSettled(page);
    await putRows(page, OFFLINE_ROWS);
    await loseSignal(page, context);
    await page.getByRole("button", { name: "Delete Ready Walk download" }).click();
    await expect(question(page, "Ready Walk")).toBeVisible();
    await layUnder(page, selector);
    const confirm = question(page, "Ready Walk").getByRole("button", { name: "Delete download" });
    expect(await doubleTap(page, context, confirm, isMobile)).toEqual(["1 Delete download", landed]);
    await expect(page.getByRole("button", { name: "Delete Ready Walk download" })).toHaveCount(0);
    await settle(page);
    await expect(page).toHaveURL(/\/saved$/);
    await expect(rowOf(page, "Newer Walk")).toHaveCount(1);
    await expect(page.getByRole("switch", { name: /^Download trails when I save/ })).toBeChecked();
    if (selector !== "#auto-dl") return;
    await page.locator(selector).click(); // the next tap counts
    await expect(page.locator(selector)).not.toBeChecked();
  });
}

test("a double tap on a download's X deletes that one only, and a later tap counts", async ({ page, context, isMobile }) => {
  await openSavedSettled(page);
  await putRows(page, OFFLINE_ROWS);
  const next = page.getByRole("button", { name: "Delete Newer Walk download" });
  const gone = () => expect(rowOf(page, "Ready Walk")).toHaveCount(0).then(() => layUnder(page, '[aria-label="Delete Newer Walk download"]'));
  expect(await doubleTap(page, context, page.getByRole("button", { name: "Delete Ready Walk download" }), isMobile, gone)).toEqual(["1 Delete Ready Walk download", "2 Delete Newer Walk download"]);
  await settle(page);
  await expect(downloadsHere(page).locator(".rows .dl")).toHaveCount(2);
  await next.click();
  await expect(rowOf(page, "Newer Walk")).toHaveCount(0);
  await expect(rowOf(page, "Updating Walk")).toHaveCount(1);
});

test("holding Enter on a download's X deletes that one only", async ({ page }) => {
  await openSavedSettled(page);
  await putRows(page, OFFLINE_ROWS);
  await page.getByRole("button", { name: "Delete Ready Walk download" }).focus();
  await page.keyboard.down("Enter");
  const next = page.getByRole("button", { name: "Delete Newer Walk download" });
  await expect(next).toBeFocused();
  for (let i = 0; i < 5; i++) await page.keyboard.down("Enter"); // still held: each is a repeat
  await page.keyboard.up("Enter");
  await settle(page);
  await expect(downloadsHere(page).locator(".rows .dl")).toHaveCount(2);
  await next.press("Enter");
  await expect(rowOf(page, "Newer Walk")).toHaveCount(0);
});

test("a double tap on Delete all only asks, and one on its question presses nothing under it", async ({ page, context, isMobile }) => {
  await openSavedSettled(page);
  await putRows(page, OFFLINE_ROWS);
  const open = downloadsHere(page).getByRole("button", { name: "Delete all" });
  const ask = page.getByRole("dialog", { name: "Delete all downloads?" });
  const confirm = ask.getByRole("button", { name: "Delete all" });
  const over = await layUnder(page, "dialog[open] .btn-danger"); // as it can be on a phone with large text
  expect(await doubleTap(page, context, open, isMobile, () => expect(ask).toBeVisible())).toEqual(["1 Delete all", "2 Delete all"]);
  await settle(page);
  await expect(ask).toBeVisible();
  await expect(rowOf(page, "Ready Walk")).toHaveCount(1);
  await over.evaluate((style) => (style as HTMLStyleElement).remove());
  await layUnder(page, "#auto-dl");
  expect(await doubleTap(page, context, confirm, isMobile)).toEqual(["1 Delete all", "2 auto-dl"]);
  await expect(downloadsHere(page)).toContainText(NONE_YET);
  await settle(page);
  const auto = page.locator("#auto-dl");
  await expect(auto).toBeChecked();
  await auto.click(); // the next tap counts
  await expect(auto).not.toBeChecked();
});

for (const [landed, selector] of [["Download all", ".downloads .group .section-head .btn"], ["Download Memorial Parks Walk", '[aria-label="Download Memorial Parks Walk"]']] as const) {
  test(`a double tap on Download under the saved trails never presses ${landed}`, async ({ page, context, isMobile }) => {
    await serveMap(context);
    await signInByEmail(page, newEmail("dl-twice"));
    await saveElsewhere(page, SIX.slice(0, 3).map(([slug]) => slug));
    await page.goto("/saved");
    const [, name] = SIX[0];
    const first = elsewhere(page).getByRole("button", { name: `Download ${name}` });
    await expect(first).toBeVisible();
    const moved = () => expect(elsewhere(page).getByRole("listitem")).toHaveCount(2).then(() => layUnder(page, selector)); // up into the downloads, and the rest shifts
    expect(await doubleTap(page, context, first, isMobile, moved)).toEqual([`1 Download ${name}`, `2 ${landed}`]);
    await settle(page);
    await expect(elsewhere(page).getByRole("listitem")).toHaveCount(2);
    await elsewhere(page).getByRole("button", { name: landed }).click(); // the next tap counts
    await expect(elsewhere(page).getByRole("listitem")).toHaveCount(landed === "Download all" ? 0 : 1);
  });
}

for (const signal of ["with", "with no"]) {
  test(`${signal} signal, deleting a trail that's no longer listed asks first in Saved, in its own words`, async ({ page, context }) => {
    await openSavedSettled(page);
    await putRows(page, [
      { osmId: 1, slug: "gone-walk-1", name: "Gone Walk", state: "ready", bytes: 6_400_000, row: { unlisted: true }, entry: { unlisted: true } },
      { osmId: 2, slug: "gone-broken-walk-2", name: "Gone Broken Walk", state: "broken", bytes: 6_400_000, row: { unlisted: true, broken: true }, entry: { unlisted: true } },
      ...OFFLINE_ROWS.slice(0, 1).map((row) => ({ ...row, osmId: 3 })),
    ]);
    if (signal !== "with") await loseSignal(page, context);
    const remove = (name: string) => page.getByRole("button", { name: `Delete ${name} download`, exact: true });
    await remove("Gone Walk").click();
    await expect(question(page, "Gone Walk")).toContainText(NEVER_AGAIN);
    await expect(question(page, "Gone Walk")).not.toContainText(CANT_UNDO);
    expect(await pageViolations(page)).toEqual([]);
    await NO_DELETE["Keep it"](question(page, "Gone Walk"));
    await expect(question(page, "Gone Walk")).toHaveCount(0);
    await expect(rowOf(page, "Gone Walk")).toHaveCount(1);
    await openAgain(remove("Gone Walk"), question(page, "Gone Walk"));
    await question(page, "Gone Walk").getByRole("button", { name: "Delete download" }).click();
    await expect(rowOf(page, "Gone Walk")).toHaveCount(0);
    // One that doesn't work offline is no loss, and a listed one can be fetched again with signal.
    await remove("Gone Broken Walk").click();
    await expect(rowOf(page, "Gone Broken Walk")).toHaveCount(0);
    await remove("Ready Walk").click();
    if (signal === "with") return expect(downloadsHere(page)).toContainText(NONE_YET);
    await expect(question(page, "Ready Walk")).toContainText(CANT_UNDO);
    await expect(question(page, "Ready Walk")).not.toContainText(NEVER_AGAIN);
  });

  test(`${signal} signal, Delete download in the Save sheet asks first for a trail that's no longer listed`, async ({ page, context }) => {
    const remove = await unsaveDownloaded(page, context, "ask-gone");
    await setList(page, { state: "ready", bytes: 6_400_000, unlisted: true });
    if (signal !== "with") await loseSignal(page, context);
    await remove.click();
    await expect(question(page, NAME)).toContainText(NEVER_AGAIN);
    await expect(question(page, NAME)).not.toContainText(CANT_UNDO);
    expect((await stored(page)).downloads).toBe(1);
    await question(page, NAME).getByRole("button", { name: "Delete download" }).click();
    await expect(sheetWords(page)).toHaveText(["Download deleted"]);
    expect((await stored(page)).downloads).toBe(0);
  });
}

test("with signal, Delete download in the Save sheet deletes a listed trail in one tap", async ({ page, context }) => {
  await (await unsaveDownloaded(page, context, "one-tap")).click();
  await expect(sheetWords(page)).toHaveText(["Download deleted"]);
  await expect(question(page, NAME)).toHaveCount(0);
});

test("Saved asks for every download that works offline, also one with a newer map", async ({ page, context }) => {
  await openSavedSettled(page);
  await putRows(page, OFFLINE_ROWS);
  await loseSignal(page, context);
  for (const { name } of OFFLINE_ROWS) {
    await page.getByRole("button", { name: `Delete ${name} download` }).click();
    await expect(question(page, name)).toBeVisible();
    await NO_DELETE["Keep it"](question(page, name));
    await expect(question(page, name)).toHaveCount(0);
    await expect(rowOf(page, name)).toHaveCount(1);
  }
});

test("Saved asks from the moment signal goes", async ({ page, context }) => {
  await serveMap(context);
  await downloadHere(page);
  await page.goto("/saved");
  await expect(rowWords(page, NAME)).toHaveText([READY]);
  await signalJustLost(page);
  await page.getByRole("button", { name: `Delete ${NAME} download` }).click();
  await expect(question(page, NAME)).toBeVisible();
  expect((await stored(page)).downloads).toBe(1);
});

test("in Saved, a download that doesn't work offline is deleted in one tap with no signal", async ({ page, context }) => {
  await openSavedSettled(page);
  await putRows(page, [{ osmId: 1, slug: "paused-walk-1", name: "Paused Walk", state: "paused" }]);
  await expect(rowOf(page, "Paused Walk")).toBeVisible();
  await loseSignal(page, context);
  await page.getByRole("button", { name: "Delete Paused Walk download" }).click();
  await expect(downloadsHere(page)).toContainText(NONE_YET);
  await expect(page.getByRole("dialog")).toHaveCount(0);
});

test("a size stays on one line", async ({ page }) => {
  await openSavedSettled(page);
  await putRows(page, LIST.slice(0, 1));
  await expect(rowOf(page, "Ready Walk")).toBeVisible();
  const said = await downloadsHere(page).innerText();
  expect(said).toContain("Works offline, 6.4\u00a0MB");
  expect(said).toContain("Usually under 10\u00a0MB each");
  expect(said).not.toMatch(/\d [MG]B/);
});

test("the setting turns automatic downloads off on this phone", async ({ page }) => {
  await page.goto("/saved");
  const auto = downloadsHere(page).getByRole("switch", { name: /^Download trails when I save or start them/ });
  await expect(auto).toBeChecked();
  await expect(downloadsHere(page)).toContainText("Usually under 10 MB each");
  await auto.click();
  await expect(auto).not.toBeChecked();
  expect(await page.evaluate(() => localStorage.getItem("ta-downloads-auto"))).toBe("off");
  await page.reload();
  await expect(auto).not.toBeChecked();
});

test("where nothing can be kept, Saved doesn't promise downloads", async ({ page }) => {
  await page.addInitScript(() => { delete (Navigator.prototype as { serviceWorker?: unknown }).serviceWorker; });
  await page.goto("/saved");
  const cannot = "This browser can't keep downloads. It may be a private window, or storage may be blocked.";
  await expect(downloadsHere(page)).toContainText(cannot);
  await expect(downloadsHere(page)).not.toContainText(NONE_YET);
  await expect(downloadsHere(page).getByRole("switch")).toHaveCount(0);
  await page.goto("/you");
  await expect(page.getByRole("link", { name: /^Offline storage/ })).toContainText(cannot);
});

test("where the phone's storage is blocked, You says so too, not to open the app again", async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(window, "indexedDB", { value: undefined });
  });
  await page.goto("/you");
  await expect(page.getByRole("link", { name: /^Offline storage/ })).toContainText("This browser can't keep downloads. It may be a private window, or storage may be blocked.");
});

test("the You page says how much is stored, signed in or not", async ({ page, context }) => {
  await serveMap(context);
  await page.goto("/you");
  const row = page.getByRole("link", { name: /^Offline storage/ });
  await expect(row).toContainText("None yet");
  await downloadHere(page);
  await page.goto("/saved");
  await expect(total(page)).toContainText("this browser lets us use");
  const size = /^[\d.]+\sMB/.exec((await total(page).textContent()) ?? "")?.[0];
  await signInByEmail(page, newEmail("dl-you"));
  await expect(page.getByRole("heading", { name: "Account" })).toBeVisible();
  await expect(row).toHaveCount(1);
  await expect(row).toContainText(`${size} in 1 download`);
  expect(await pageViolations(page)).toEqual([]);
  await row.click();
  await expect(page).toHaveURL(/\/saved#downloads$/);
});

test("You works when the code for its storage row can't load, and the row comes with the next signal", async ({ page, context }) => {
  let lost = true;
  await failCode(context, "data-boxed", () => lost);
  const missing = page.waitForResponse((r) => r.status() === 404 && r.url().includes("/_next/static/chunks/"));
  await page.goto("/you");
  await missing;
  await page.waitForTimeout(1000); // what a missing file breaks comes a moment later
  await expect(page.getByRole("button", { name: "Sign in" })).toBeVisible();
  const row = page.getByRole("link", { name: /^Offline storage/ });
  await expect(row).toHaveCount(0);
  lost = false;
  await context.setOffline(true);
  await context.setOffline(false);
  await expect(row).toContainText("None yet");
  await context.unrouteAll({ behavior: "ignoreErrors" }); // other code may still be on its way
});

/** What reaches past the screen's right edge, or past its own button. 320, not innerWidth: on a phone that grows with what overflows. */
const pastEdge = (page: Page, width: number) =>
  page.getByRole("main").evaluate((main, width) => [...main.querySelectorAll("*:not(.visually-hidden, option)")].filter((e) => e.getBoundingClientRect().right > width + 0.5 || (e.matches(".btn") && e.scrollWidth > e.clientWidth + 1)).map((e) => `${e.tagName}.${e.className}: ${e.textContent}`), width);

test("Saved and its downloads fit 320 px with text twice the size, with targets of 44 px", async ({ page, context }) => {
  await serveMap(context);
  await signInByEmail(page, newEmail("dl-large"));
  await saveElsewhere(page, SIX.map(([slug]) => slug));
  await openSavedSettled(page);
  await putRows(page, LIST, { osmId: 3, percent: 40 });
  await expect(rowOf(page, "Tight Walk")).toBeVisible();
  await expect(elsewhere(page)).toBeVisible();
  const small = await downloadsHere(page).locator("button, a").evaluateAll((all) => all.filter((e) => !e.closest("dialog")).filter((e) => { const { width, height } = e.getBoundingClientRect(); return width < 44 || height < 44; }).map((e) => e.outerHTML));
  expect(small).toEqual([]);
  for (const percent of [100, 200]) {
    await page.setViewportSize({ width: 320, height: 720 });
    await page.evaluate((p) => { document.documentElement.style.fontSize = `${p}%`; }, percent);
    expect.soft(await pastEdge(page, 320), `${percent}%`).toEqual([]);
    // Nor is a name squeezed until its words break into letters.
    const squeezed = await downloadsHere(page).locator("li strong").evaluateAll((all) => all.filter((e) => e.getBoundingClientRect().width < 5 * Number.parseFloat(getComputedStyle(e).fontSize) && e.getBoundingClientRect().height > 60).map((e) => e.textContent));
    expect.soft(squeezed, `${percent}%`).toEqual([]);
  }
});

test.describe("Saved in a browser on an iPhone", () => {
  test.use({ userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.5 Mobile/15E148 Safari/604.1" });

  test("the guide comes before a download from Saved, for one and for all", async ({ page, context }) => {
    await serveMap(context);
    await signInByEmail(page, newEmail("dl-iphone"));
    await saveElsewhere(page, [FIXTURE_SLUG, ACT_SLUG, SIX[0][0]]);
    await page.goto("/saved");
    await expect(downloadsHere(page).getByRole("note")).toContainText("On iPhone, add this app to your Home Screen.");
    const one = page.getByRole("button", { name: `Download ${NAME}` });
    await one.press("Enter");
    const guide = page.getByRole("dialog", { name: "Add to Home Screen first" });
    await expect(guide).toContainText("To use this offline, add Trailaroo to your Home Screen");
    await guide.getByRole("button", { name: "Close" }).press("Enter");
    await expect(one).toBeFocused();
    expect(await listed(page)).toEqual([]);
    await openAgain(one, guide);
    await guide.getByRole("button", { name: "Download here anyway" }).press("Enter");
    await expect(rowWords(page, NAME)).toHaveText([READY], { timeout: 20_000 });
    await expect(page.locator("body")).not.toBeFocused();
    await elsewhere(page).getByRole("button", { name: "Download all" }).click();
    await expect(guide).toContainText("To use these offline, add Trailaroo to your Home Screen, open it there and download your trails.");
    await guide.getByRole("button", { name: "Download here anyway" }).click();
    await expect(elsewhere(page)).toHaveCount(0);
    await expect(rowWords(page, ACT_NAME)).toHaveText([READY], { timeout: 30_000 });
  });
});

// ---------- Reports from hikers, past their time ----------

/** A short trail with a water point, that no other test opens. */
const REPORTED = { url: "/trails/terrys-creek-walk-9101830", api: "/v1/trails/terrys-creek-walk-9101830/conditions", water: "n11998011890" };
/** One nobody has reported on. */
const NO_REPORTS = "/trails/pioneer-creek-walk-16102614";
const DAY_MS = 24 * 60 * 60 * 1000;
const reportsHere = (page: Page) => page.locator("#conditions .notice").filter({ visible: true });

/** Two hikers' reports, before the page is opened: mud for 3 days, and no water for 7. Reports from other runs may be there too. */
async function report(page: Page, tag: string): Promise<void> {
  await signInByEmail(page, newEmail(tag));
  for (const data of [{ type: "muddy" }, { type: "tank-empty", waterPoi: REPORTED.water }]) {
    const made = await page.request.post(REPORTED.api, { headers: { "Idempotency-Key": crypto.randomUUID(), origin: new URL(page.url()).origin }, data });
    expect(made.status()).toBe(201);
  }
  // The server keeps the page for a minute or more. The build's own key has it made again now, with the reports.
  const { preview } = z.object({ preview: z.object({ previewModeId: z.string() }) }).parse(JSON.parse(readFileSync(new URL("../.next/prerender-manifest.json", import.meta.url), "utf8")));
  await page.request.get(REPORTED.url, { headers: { "x-prerender-revalidate": preview.previewModeId } });
  const html = await (await page.request.get(REPORTED.url)).text();
  expect(html).toContain("Reported muddy");
  expect(html).toContain("Water at");
}
/** The conditions' own code is here: its button is. */
const toolsHere = (page: Page) => page.locator("#conditions").getByRole("button", { name: "Report conditions" });

for (const how of ["downloaded", "only visited"]) {
  test(`an expired report never shows on a page that's ${how}, opened in flight mode`, async ({ page, context }) => {
    await serveMap(context);
    await report(page, "expired");
    await page.evaluate(() => navigator.serviceWorker.ready);
    if (how === "downloaded") await downloadHere(page, REPORTED.url);
    else {
      await page.goto(REPORTED.url);
      await page.waitForFunction(() => !!navigator.serviceWorker.controller);
      await page.reload(); // now the service worker keeps it
    }
    await page.locator("#cond-h").scrollIntoViewIfNeeded();
    await expect(toolsHere(page)).toBeVisible();
    await expect(reportsHere(page).filter({ hasText: "muddy" }).first()).toBeVisible();
    await page.waitForLoadState("networkidle");

    await page.clock.install({ time: Date.now() + 4 * DAY_MS });
    await page.addInitScript(() => {
      // Everything about mud that's on show, whenever it is.
      const seen: string[] = [];
      Object.assign(window, { seen });
      const look = () => {
        for (const el of document.querySelectorAll<HTMLElement>("#conditions .notice")) if (el.textContent?.includes("muddy") && el.checkVisibility()) seen.push(document.readyState);
      };
      new MutationObserver(look).observe(document, { childList: true, subtree: true, attributes: true });
      setInterval(look, 50);
    });
    await context.setOffline(true);
    await expect(async () => {
      await page.goto(REPORTED.url).catch(() => {});
      await expect(page.locator("#cond-h")).toBeVisible({ timeout: 2000 });
    }).toPass({ timeout: 15_000 });
    await page.locator("#cond-h").scrollIntoViewIfNeeded();
    await expect(toolsHere(page)).toBeVisible();
    await settle(page);
    await expect(reportsHere(page).filter({ hasText: "muddy" })).toHaveCount(0);
    await expect(reportsHere(page).filter({ hasText: "Water at" }).first()).toBeVisible(); // it has 3 days left
    expect(await page.evaluate(() => (window as unknown as { seen: string[] }).seen.filter((at) => at !== "loading"))).toEqual([]);
  });
}

test("with weak signal the phone never notices, the reports are asked for again", async ({ page, context }) => {
  await page.clock.install();
  let lost = true;
  await context.route("**/v1/trails/*/conditions", (route) => (lost ? route.abort("timedout") : route.continue()));
  await page.goto(NO_REPORTS);
  await page.locator("#cond-h").scrollIntoViewIfNeeded();
  await expect(toolsHere(page)).toBeVisible();
  await page.waitForLoadState("networkidle");
  lost = false;
  const answered = page.waitForResponse((r) => r.url().endsWith("/conditions") && r.ok());
  await page.clock.runFor(31_000);
  await answered;
});

test("an answer that took long never takes away the newer reports", async ({ page, context }) => {
  await page.clock.install();
  let answerFirst = () => {};
  const first = new Promise<void>((done) => { answerFirst = done; });
  let asked = 0;
  const muddy = { id: "r1", kind: "condition", type: "muddy", note: null, waterPoi: null, author: "Sam", createdAt: new Date().toISOString(), expiresAt: null, unconfirmed: false, disputed: false, confirmations: 0, mine: false, state: "live" };
  await context.route("**/v1/trails/*/conditions", async (route) => {
    if (++asked > 1) return route.fulfill({ json: [muddy] });
    await first;
    return route.fulfill({ json: [] });
  });
  await page.goto(NO_REPORTS);
  await page.locator("#cond-h").scrollIntoViewIfNeeded();
  await expect(toolsHere(page)).toBeVisible();
  await expect.poll(() => asked).toBe(1);
  await page.clock.runFor(31_000);
  await expect(reportsHere(page).filter({ hasText: "muddy" }).first()).toBeVisible();
  const late = page.waitForEvent("requestfinished", (r) => r.url().endsWith("/conditions"));
  answerFirst();
  await late;
  await page.clock.runFor(1000);
  await expect(reportsHere(page).filter({ hasText: "muddy" }).first()).toBeVisible();
});

for (const [when, tools, by] of [
  ["before its code is here, as time passes", false, "time"],
  ["when only the page's own copy could be had, as time passes", true, "time"],
  ["when only the page's own copy could be had, as the page comes back", true, "return"],
  ["with a fresh list, as time passes", "fresh", "time"],
  ["with a fresh list, as the page comes back", "fresh", "return"],
] as const) {
  test(`a report that expires on an open page goes, ${when}`, async ({ page, context }) => {
    await serveMap(context);
    await report(page, "expiring");
    await page.clock.install();
    if (!tools) await failCode(context, "vote-${", () => true);
    if (tools !== "fresh") await context.route(`**${REPORTED.api}`, (route) => route.abort());
    await page.goto(REPORTED.url);
    await page.locator("#cond-h").scrollIntoViewIfNeeded();
    if (tools) await expect(toolsHere(page)).toBeVisible();
    await page.waitForLoadState("networkidle");
    await expect(reportsHere(page).filter({ hasText: "muddy" }).first()).toBeVisible();
    await page.locator(".trail-map").scrollIntoViewIfNeeded();
    const map = page.locator(".trail-map .map-canvas");
    await expect(map).toHaveAttribute("data-water", new RegExp(`${REPORTED.water}:dry`));
    await context.route(`**${REPORTED.api}`, (route) => route.abort());
    /** Days go by: with the page open, or with the phone asleep, when its timers stop. */
    const pass = async (days: number) => {
      if (by === "time") return page.clock.fastForward(days * DAY_MS);
      await page.clock.setSystemTime(Date.now() + 8 * days * DAY_MS);
      await comeBack(page);
    };
    if (by === "time") {
      await pass(4);
      await expect(reportsHere(page).filter({ hasText: "muddy" })).toHaveCount(0);
      await expect(reportsHere(page).filter({ hasText: "Water at" }).first()).toBeVisible();
      await pass(4);
    } else await pass(1);
    await expect(reportsHere(page)).toHaveCount(0);
    await expect(map).toHaveAttribute("data-water", "");
    await expect(page.locator("#conditions")).not.toContainText("No current reports"); // nobody has said so
  });
}

// A kept page can only say what was reported when it was saved (docs/mockups/trail.html).
for (const [what, tag] of [["had no reports when it was saved", undefined], ["has only reports that have expired since", "all-expired"]] as const) {
  test(`a kept page that ${what} says when that was, and shows newer ones once there's signal`, async ({ page, context }) => {
    await serveMap(context);
    const url = tag ? REPORTED.url : NO_REPORTS;
    if (tag) await report(page, tag);
    else await page.goto("/");
    await page.evaluate(() => navigator.serviceWorker.ready);
    await downloadHere(page, url);
    await page.waitForLoadState("networkidle");
    const day = new Intl.DateTimeFormat("en-AU", { day: "numeric", month: "long" }).format(Date.now());
    await page.clock.install({ time: Date.now() + 8 * DAY_MS });
    await context.setOffline(true);
    await expect(async () => {
      await page.goto(url).catch(() => {});
      await expect(page.locator("html[data-saved-at]")).toBeAttached({ timeout: 2000 });
    }).toPass({ timeout: 15_000 });
    await page.locator("#cond-h").scrollIntoViewIfNeeded();
    await expect(toolsHere(page)).toBeVisible();
    const words = page.locator("#conditions p.meta").filter({ visible: true });
    await expect(words).toHaveText([new RegExp(`^No current reports from hikers in the copy saved on ${day}( \\d{4})?\\. There may be newer ones\\. They show when you have signal\\.$`)]);
    await expect(reportsHere(page)).toHaveCount(0);

    await page.clock.setSystemTime(Date.now());
    await context.route(`**/v1/trails/*/conditions`, (route) => route.fulfill({ json: [] }));
    await context.setOffline(false);
    await expect(words).toHaveText(["No current reports from hikers. Seen something on the trail? Report it."]);
  });
}

test("an expired report is hidden before any of the app's code runs", async ({ page, context }) => {
  await serveMap(context);
  await report(page, "no-code");
  await page.evaluate(async () => { // it would bring the code from the phone
    for (const worker of await navigator.serviceWorker.getRegistrations()) await worker.unregister();
  });
  await page.goto("about:blank");
  await context.route("**/_next/static/chunks/*.js", (route) => route.abort());
  await page.goto(REPORTED.url);
  await expect(reportsHere(page).filter({ hasText: "muddy" }).first()).toBeVisible();
  await page.clock.install({ time: Date.now() + 4 * DAY_MS });
  await page.reload();
  await expect(page.locator("#cond-h")).toBeVisible();
  await expect(reportsHere(page).filter({ hasText: "Water at" }).first()).toBeVisible();
  await expect(reportsHere(page).filter({ hasText: "muddy" })).toHaveCount(0);
});
