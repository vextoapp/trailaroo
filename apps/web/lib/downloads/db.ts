// The phone's database of downloaded trails. Its own IndexedDB database ("trailaroo-offline"), apart from the
// recorder's and the outbox's. Load only from lazy chunks: Dexie stays out of first-load JS.
import type { Tile } from "@trailaroo/core/tile-cover";
import Dexie, { type EntityTable } from "dexie";
import type { KeptTrail } from "../recorder/kept-trails";

export type MapFile = "basemap" | "terrain";
/** The last zoom level each map file holds. */
export const MAX_ZOOM: Record<MapFile, number> = { basemap: 14, terrain: 11 };

/** What one copy of a trail needs. `basemap` and `terrain` are the map files' ETags: the version its tiles came from. */
export type Pack = { basemap: string; terrain: string; tiles: string[]; files: string[]; trail: KeptTrail; bytes: number; at: number };
/** A copy still being fetched, with the trail page waiting to be put in place. */
export type Pending = Pack & { html?: string };
export type Stop = "paused" | "failed" | "no-room";
export type Download = { osmId: number; slug: string; name: string; active?: Pack; pending?: Pending; stop?: Stop; broken?: boolean; unlisted?: boolean; newerMap?: boolean; addedAt: number };
/** `data` is empty when the map file has no tile there. */
export type StoredTile = { key: string; data: ArrayBuffer };
/** The part of a map file's header the map asks for before any tile. */
export type StoredHeader = { key: string; minzoom: number; maxzoom: number; bounds: [number, number, number, number] };

export const tileKey = (version: string, file: MapFile, [z, x, y]: Tile) => `${version}|${file}|${z}/${x}/${y}`;
export const headerKey = (version: string, file: MapFile) => `${version}|${file}`;

export type DownloadsDb = Dexie & {
  downloads: EntityTable<Download, "osmId">;
  tiles: EntityTable<StoredTile, "key">;
  headers: EntityTable<StoredHeader, "key">;
};

export function openDownloads(name = "trailaroo-offline"): DownloadsDb {
  const db = new Dexie(name) as DownloadsDb;
  db.version(1).stores({ downloads: "osmId, slug", tiles: "key", headers: "key" });
  return db;
}
