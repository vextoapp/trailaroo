// The service worker's rule for the map's lettering and icons kept by a download (app/sw.ts). Their addresses stay the
// same from release to release, so a kept copy is also checked against the server each time it's used.

/** The kept file at once, if there is one; the server's copy then replaces it for next time. */
export async function keptAndRefreshed(cacheName: string, url: string, event: Pick<ExtendableEvent, "waitUntil">): Promise<Response | undefined> {
  const kept = await caches.match(url, { cacheName, ignoreVary: true });
  // With no signal, or no room for the new copy, the kept one stays.
  if (kept) event.waitUntil(refresh(cacheName, url).catch(() => undefined));
  return kept;
}

async function refresh(cacheName: string, url: string): Promise<void> {
  const fresh = await fetch(url, { cache: "no-cache" }); // asks the server, which can answer "not changed"
  if (!fresh.ok) return;
  await fresh.clone().arrayBuffer(); // all of it has arrived
  const cache = await caches.open(cacheName);
  // The download may have been deleted meanwhile.
  if (await cache.match(url, { ignoreVary: true })) await cache.put(url, fresh);
}
