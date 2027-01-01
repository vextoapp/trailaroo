// A new release of the app, as a phone with a kept trail sees it.
import { createServer, request as httpRequest } from "node:http";
import type { AddressInfo } from "node:net";
import { type BrowserContext, expect, type Page } from "@playwright/test";

/** Leaves only what downloads and the installed app keep: no visited copies, and nothing in the browser's own cache. */
export async function emptyOtherCaches(page: Page, context: BrowserContext): Promise<void> {
  await page.evaluate(async () => { for (const name of await caches.keys()) if (!/-precache-|^offline-/.test(name)) await caches.delete(name); });
  const browser = await context.newCDPSession(page);
  await browser.send("Network.clearBrowserCache");
  await browser.detach(); // left open, it tells the page there's signal after `setOffline`
}

/** A new release: its service worker lists none of today's app files, so the ones in the precache are cleared away. */
export async function release(page: Page, context: BrowserContext): Promise<void> {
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

const backwards = (text: string) => [...text].reverse().join("");

/**
 * The app behind a server of our own that can move on to a second release: the same app, whose every script, style and
 * precached page has another name or revision, and whose old files the server no longer has. The service worker is the
 * real one, but slower to clear a file, as on a phone: it takes over the page well before the old release's files are gone.
 */
export async function twoReleases(baseURL = ""): Promise<{ origin: string; next: () => void; hold: (path: RegExp) => { asked: Promise<void>; go: () => void }; close: () => void }> {
  const worker = await (await fetch(new URL("/serwist/sw.js", baseURL))).text();
  const build = /\/_next\/static\/([^/"]+)\/_buildManifest\.js/.exec(worker)?.[1];
  if (!build) throw new Error("no build in the service worker");
  const ids = new RegExp(`${build}|${backwards(build)}`, "g");
  /** From one release's names to the other's, either way. They keep their length: React's page data counts characters. */
  const swap = (text: string) => text.replace(/(static\/chunks\/)([\w.~-]+)(\.(?:js|css))/g, (_, dir, name, type) => dir + backwards(name) + type).replace(ids, backwards);
  const slowly = "{const clear=Cache.prototype.delete;Cache.prototype.delete=async function(...file){await new Promise((done)=>setTimeout(done,20));return clear.apply(this,file)}}";

  let second = false;
  const held: { path: RegExp; seen: () => void; let: Promise<void> }[] = [];
  const server = createServer(async (req, res) => {
    const url = req.url ?? "/";
    const wait = held.find(({ path }) => path.test(url));
    wait?.seen();
    await wait?.let;
    const later = second; // as things are once it's let through
    const headers = { ...req.headers, "accept-encoding": "identity" };
    req.pipe(httpRequest(new URL(later ? swap(url) : url, baseURL), { method: req.method, headers }, async (up) => {
      const type = up.headers["content-type"] ?? "";
      if (!later || !/html|javascript|css|x-component/.test(type)) {
        res.writeHead(up.statusCode ?? 502, up.headers);
        return void up.pipe(res);
      }
      let body = swap(Buffer.concat(await up.toArray()).toString());
      if (url.startsWith("/serwist/sw.js")) body = slowly + body.replace(/(revision:")([^"]+)/g, (_, key, revision) => key + backwards(revision));
      const { "content-length": _, "transfer-encoding": __, ...rest } = up.headers;
      res.writeHead(up.statusCode ?? 502, rest).end(body);
    }).on("error", () => res.destroy())); // asked by a worker that was stopped
  });
  await new Promise<void>((done) => server.listen(0, "localhost", done));
  return {
    origin: `http://localhost:${(server.address() as AddressInfo).port}`,
    next: () => { second = true; },
    /** Keeps requests for `path` waiting until `go`. */
    hold: (path) => {
      let go = () => {};
      let seen = () => {};
      const asked = new Promise<void>((done) => { seen = done; });
      held.push({ path, seen: () => seen(), let: new Promise<void>((done) => { go = done; }) });
      return { asked, go: () => go() };
    },
    close: () => { server.closeAllConnections(); server.close(); },
  };
}
