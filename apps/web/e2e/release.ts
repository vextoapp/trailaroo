// A new release of the app, as a phone with a kept trail sees it.
import { type BrowserContext, expect, type Page } from "@playwright/test";

/** Leaves only what downloads and the installed app keep: no visited copies, and nothing in the browser's own cache. */
export async function emptyOtherCaches(page: Page, context: BrowserContext): Promise<void> {
  await page.evaluate(async () => { for (const name of await caches.keys()) if (!/-precache-|^offline-/.test(name)) await caches.delete(name); });
  await (await context.newCDPSession(page)).send("Network.clearBrowserCache");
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
