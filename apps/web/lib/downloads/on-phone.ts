// What Saved and the You page say about the downloads on this phone. The database is the truth; the quick list only adds
// what the database doesn't know: what's running, and what was just found out. Load only from lazy chunks, like the
// downloader.
import { type Download, type DownloadsDb, osmIdOf } from "./db";
import { entryOf } from "./downloader";
import { type Entry, worksOffline } from "./index-store";
import { APP_FILES, MAP_ASSETS, PAGES } from "./page-pack";

/** `name` is undefined until the trail's details have been fetched. */
export type Item = { osmId: number; slug: string; name?: string; entry: Entry & { percent?: number } };

/** Newest first. `listed`: the quick list as it was when `rows` were read. */
export function itemsOf(rows: Download[], listed: Item["entry"][]): Item[] {
  // One that had no room for even its row is only in the quick list.
  const unbegun = listed.filter((e) => e.state === "no-room" && !rows.some((row) => row.osmId === e.osmId));
  return [
    ...unbegun.map((entry) => ({ osmId: entry.osmId, slug: entry.slug, name: undefined, entry })),
    ...[...rows].sort((a, b) => b.addedAt - a.addedAt).map((row) => {
      const own = entryOf(row, false);
      const said = listed.find((e) => e.osmId === row.osmId);
      // A full or blocked small storage keeps an old list, and that can't say whether a copy works, only that one is broken.
      const entry = said && (said.state === "broken" || worksOffline(said) === worksOffline(own)) ? said : own;
      return { osmId: row.osmId, slug: row.slug, name: row.name === row.slug ? undefined : row.name, entry };
    }),
  ];
}

/** "Hermitage foreshore walk": for a trail that isn't in the list of trails either. */
export function nameFromSlug(slug: string): string {
  const words = slug.replace(`-${osmIdOf(slug)}`, "").replaceAll("-", " ");
  return words.charAt(0).toUpperCase() + words.slice(1);
}

/** What all downloads take up together. A piece that several of them use is stored, and counted, once. */
export async function storedBytes(db: DownloadsDb): Promise<number> {
  let bytes = 0;
  await db.tiles.each(({ data }) => { bytes += data.byteLength; });
  for (const name of [PAGES, APP_FILES, MAP_ASSETS]) {
    const cache = await caches.open(name);
    for (const key of await cache.keys()) bytes += (await (await cache.match(key, { ignoreVary: true }))?.blob())?.size ?? 0;
  }
  return bytes;
}
