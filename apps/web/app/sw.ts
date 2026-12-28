/// <reference lib="esnext" />
/// <reference lib="webworker" />
import { defaultCache } from "@serwist/turbopack/worker";
import type { PrecacheEntry, SerwistGlobalConfig, SerwistPlugin } from "serwist";
import { ExpirationPlugin, NetworkFirst, NetworkOnly, Serwist } from "serwist";
import { APP_FILES, MAP_ASSETS, PAGES } from "@/lib/downloads/page-pack";
import { keptAndRefreshed } from "@/lib/sw-map-files";
import { trailPage } from "@/lib/sw-trail-page";
import { TILES_URL, tilesPrefix } from "@/lib/tiles";

declare global {
  interface WorkerGlobalScope extends SerwistGlobalConfig {
    __SW_MANIFEST: (PrecacheEntry | string)[] | undefined;
  }
}
declare const self: ServiceWorkerGlobalScope;

/** NetworkFirst treats a 502 or 503 as an answer; this makes it a failure, so the last good copy is served instead. */
const failOnBadStatus: SerwistPlugin = {
  fetchDidSucceed: async ({ response }) => {
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    return response;
  },
};

type Asked = { request: Request; event: ExtendableEvent };
/** The routes for everything that isn't downloaded, for the handlers below to fall back on. */
const usual = new Serwist({ runtimeCaching: defaultCache });
const asUsual = ({ request, event }: Asked): Promise<Response> => usual.handleRequest({ request, event }) ?? fetch(request);

/** What a download keeps at `url`. A cache that can't be read counts as nothing kept. */
const keptIn = (cacheName: string, url: string) => caches.match(url, { cacheName, ignoreVary: true }).catch(() => undefined);
/** A file from a download first, else as usual. */
const keptFirst = (cacheName: string) => async (asked: Asked) => (await keptIn(cacheName, asked.request.url)) ?? asUsual(asked);

/** The map's lettering and icons: a download's copy, refreshed for next time, else as usual. */
const mapFile = async (asked: Asked) => (await keptAndRefreshed(MAP_ASSETS, asked.request.url, asked.event).catch(() => undefined)) ?? asUsual(asked);
const PHOTOS = tilesPrefix(TILES_URL, location.origin);

const TRAIL_PAGE = /^\/trails\/[^/]+$/;
/** A trail page, opened or followed as a link. With nothing kept it's handled as usual, visited copy included. */
async function openTrail({ request, event, url }: Asked & { url: URL }): Promise<Response> {
  // Caught before anything is awaited: with no signal it rejects at once, and it may go unused.
  const preload = event instanceof FetchEvent ? (event.preloadResponse as Promise<Response | undefined>).catch(() => undefined) : undefined;
  const copy = await keptIn(PAGES, url.pathname); // the page is the same whatever the query says
  if (!copy) return asUsual({ request, event });
  if (preload) event.waitUntil(preload); // the kept page may answer first
  return trailPage({ request, network: async () => (await preload) ?? fetch(request), kept: async () => copy }).catch(() => asUsual({ request, event }));
}

const serwist = new Serwist({
  precacheEntries: self.__SW_MANIFEST,
  precacheOptions: {
    // A hike's page is /activities?id=… and "Start this trail" opens /record?trail=…: one precached page each, whatever
    // the value (it's read in the browser).
    urlManipulation: ({ url }) => {
      const param = { "/activities": "id", "/record": "trail" }[url.pathname];
      return param && [...url.searchParams.keys()].every((k) => k === param) ? [new URL(url.pathname, url.origin)] : [];
    },
  },
  skipWaiting: true,
  clientsClaim: true,
  navigationPreload: true,
  runtimeCaching: [
    // A download fetches pages and files it will keep itself: always the network, never a cache.
    { matcher: ({ request, sameOrigin }) => sameOrigin && request.headers.has("X-Offline-Download"), handler: new NetworkOnly() },
    // Sign-in and the API: always the network, never cached (personal data, sessions). Offline writes go through the outbox (M3 plan 5).
    { matcher: ({ url, sameOrigin }) => sameOrigin && (url.pathname.startsWith("/api/") || url.pathname.startsWith("/v1/")), handler: new NetworkOnly() },
    // Map tiles are read with range requests, which don't cache cleanly. A download's tiles never get here: the page
    // reads them itself (lib/downloads/stored-tiles.ts).
    { matcher: ({ url }) => url.pathname.endsWith(".pmtiles"), handler: new NetworkOnly() },
    // The trailhead forecast: fresh when online, the last copy offline (the panel shows its age and hides old hints).
    {
      matcher: ({ url, sameOrigin }) => sameOrigin && url.pathname.startsWith("/weather/"),
      handler: new NetworkFirst({
        cacheName: "weather",
        networkTimeoutSeconds: 5,
        plugins: [failOnBadStatus, new ExpirationPlugin({ maxEntries: 50, maxAgeSeconds: 7 * 24 * 60 * 60 })],
      }),
    },
    // Official alerts: fresh when online, the last copy offline (the panel shows its age and hides alerts whose time is up).
    {
      matcher: ({ url, sameOrigin }) => sameOrigin && url.pathname === "/conditions/alerts.json",
      handler: new NetworkFirst({
        cacheName: "alerts",
        networkTimeoutSeconds: 5,
        plugins: [failOnBadStatus, new ExpirationPlugin({ maxEntries: 1, maxAgeSeconds: 7 * 24 * 60 * 60 })],
      }),
    },
    // Downloaded trails: the page, the app files of the release it came from, and the map's lettering, icons and photos.
    { matcher: ({ url, request, sameOrigin }) => sameOrigin && TRAIL_PAGE.test(url.pathname) && (request.mode === "navigate" || request.headers.get("RSC") === "1"), handler: openTrail },
    { matcher: ({ url, sameOrigin }) => sameOrigin && url.pathname.startsWith("/_next/static/"), handler: keptFirst(APP_FILES) },
    { matcher: ({ url, sameOrigin }) => sameOrigin && url.pathname.startsWith("/map/"), handler: mapFile },
    { matcher: ({ url }) => url.href.startsWith(PHOTOS), handler: keptFirst(MAP_ASSETS) }, // the map itself has its own route, above
    ...defaultCache,
  ],
  fallbacks: {
    entries: [{ url: "/~offline", matcher: ({ request }) => request.destination === "document" }],
  },
});

serwist.addEventListeners();
