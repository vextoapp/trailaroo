// Map tiles kept on the phone, read before the network. Load only from lazy chunks: Dexie stays out of first-load JS.
import type { Position } from "@trailaroo/core/client";
import { tilesAround } from "@trailaroo/core/tile-cover";
import { liveQuery } from "dexie";
import type { AddProtocolAction } from "maplibre-gl";
import * as z from "zod/mini";
import { type Download, type DownloadsDb, headerKey, type MapFile, tileKey } from "./db";

const packSchema = z.object({ basemap: z.string(), terrain: z.string(), at: z.number() });
const headerSchema = z.object({ minzoom: z.number(), maxzoom: z.number(), bounds: z.tuple([z.number(), z.number(), z.number(), z.number()]) });
const tileSchema = z.object({ data: z.instanceof(ArrayBuffer) });

/** A map file's address, alone (its TileJSON) or followed by a tile's zoom, column and row. */
const MAP_URL = /\/(basemap|terrain)\.pmtiles(?:\/(\d+)\/(\d+)\/(\d+))?$/;
/** The maps' lowest zoom: a tile stored at this level means there's something to draw around it. */
const COVER_ZOOM = 8;

/** Each file's stored versions, newest first. */
type Versions = Record<MapFile, string[]>;
function versionsOf(downloads: Download[]): Versions {
  const packs = downloads
    .flatMap((d) => [d.active, d.pending])
    .flatMap((p) => {
      const pack = packSchema.safeParse(p);
      return pack.success ? [pack.data] : [];
    })
    .sort((a, b) => b.at - a.at);
  return { basemap: [...new Set(packs.map((p) => p.basemap))], terrain: [...new Set(packs.map((p) => p.terrain))] };
}

const NONE: Versions = { basemap: [], terrain: [] };
/** How long a map waits for the phone's database: one that never answers must not stall it. */
const WAIT_MS = 2000;
const after = <T>(ms: number, value: T) => new Promise<T>((done) => setTimeout(done, ms, value));
const readVersions = (db: DownloadsDb): Promise<Versions> => db.downloads.toArray().then(versionsOf, () => NONE);

/** The versions in use, held in memory and re-read when the downloads change (in this tab or another). */
function watchVersions(db: DownloadsDb, waitMs: number): () => Promise<Versions> {
  let current = NONE;
  const keep = (versions: Versions) => {
    current = versions;
  };
  // Read once outright: liveQuery says nothing at all when the database can't open.
  const first = Promise.race([readVersions(db).then(keep), after(waitMs, undefined)]);
  liveQuery(() => db.downloads.toArray()).subscribe({
    next: (downloads) => keep(versionsOf(downloads)),
    error: (error) => console.error("downloads", error),
  });
  return () => first.then(() => current);
}

/** The stored answer to a map request, or undefined when the phone has none. */
async function fromPhone(db: DownloadsDb, versions: Versions, url: string): Promise<{ data: unknown } | undefined> {
  const match = MAP_URL.exec(url);
  if (!match) return;
  const file = match[1] as MapFile;
  const [, , zoom, x, y] = match;
  for (const version of versions[file]) {
    if (zoom === undefined) {
      const header = headerSchema.safeParse(await db.headers.get(headerKey(version, file)));
      // The shape pmtiles' Protocol returns.
      if (header.success) return { data: { tiles: [`${url}/{z}/{x}/{y}`], ...header.data } };
    } else {
      const tile = tileSchema.safeParse(await db.tiles.get(tileKey(version, file, [Number(zoom), Number(x), Number(y)])));
      // As pmtiles answers for a tile the file doesn't have: no bytes for a vector tile, null for a picture.
      if (tile.success) return { data: tile.data.data.byteLength ? new Uint8Array(tile.data.data) : file === "basemap" ? new Uint8Array() : null };
    }
  }
}

/** `network` (the pmtiles protocol), asked only for what isn't stored on the phone. */
export function withStored(db: DownloadsDb, network: AddProtocolAction, waitMs = WAIT_MS): AddProtocolAction {
  const versions = watchVersions(db, waitMs);
  return async (request, abort) => (await fromPhone(db, await versions(), request.url).catch(() => undefined)) ?? network(request, abort);
}

/**
 * `create`'s handler, made anew after a request fails: pmtiles keeps a failed header or directory for good, so the
 * same one would never ask again, even once signal returns.
 */
export function renewedOnFailure(create: () => AddProtocolAction): AddProtocolAction {
  let current = create();
  return async (request, abort) => {
    const used = current;
    try {
      return await used(request, abort);
    } catch (error) {
      if (used === current && !abort.signal.aborted) current = create();
      throw error;
    }
  };
}

/** Whether a map centred on `at` has something stored to draw. */
export async function coversPoint(db: DownloadsDb, at: Position, waitMs = WAIT_MS): Promise<boolean> {
  const tile = tilesAround([[at]], 0, COVER_ZOOM).at(-1);
  if (!tile) return false;
  for (const version of (await Promise.race([readVersions(db), after(waitMs, NONE)])).basemap) {
    const stored = tileSchema.safeParse(await db.tiles.get(tileKey(version, "basemap", tile)).catch(() => undefined));
    if (stored.success && stored.data.data.byteLength > 0) return true;
  }
  return false;
}
