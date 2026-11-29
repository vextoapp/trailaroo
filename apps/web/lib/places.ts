import { type Place, placeFileSchema } from "@trailaroo/core/places";

let pending: Promise<Place[]> | undefined;

/**
 * The place list for search (about 170 KB gzipped), from our own /places.json. Fetched once per page,
 * only when search is first used; the service worker keeps it for offline use. A failed load can be retried.
 */
export function loadPlaces(): Promise<Place[]> {
  pending ??= fetch("/places.json")
    .then((r) => {
      if (!r.ok) throw new Error(`places ${r.status}`);
      return r.json();
    })
    .then((body: unknown) => placeFileSchema.parse(body).places)
    .catch((e: unknown) => {
      pending = undefined;
      throw e;
    });
  return pending;
}
