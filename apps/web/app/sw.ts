/// <reference lib="esnext" />
/// <reference lib="webworker" />
import { defaultCache } from "@serwist/turbopack/worker";
import type { PrecacheEntry, SerwistGlobalConfig, SerwistPlugin } from "serwist";
import { ExpirationPlugin, NetworkFirst, NetworkOnly, Serwist } from "serwist";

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
    // Sign-in and the API: always the network, never cached (personal data, sessions). Offline writes go through the outbox (M3 plan 5).
    { matcher: ({ url, sameOrigin }) => sameOrigin && (url.pathname.startsWith("/api/") || url.pathname.startsWith("/v1/")), handler: new NetworkOnly() },
    // Map tiles are read with range requests, which don't cache cleanly. Offline maps arrive in M5.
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
    ...defaultCache,
  ],
  fallbacks: {
    entries: [{ url: "/~offline", matcher: ({ request }) => request.destination === "document" }],
  },
});

serwist.addEventListeners();
