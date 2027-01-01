// The phone's database of downloaded trails. Its own IndexedDB database ("trailaroo-offline"), apart from the
// recorder's and the outbox's. Load only from lazy chunks: Dexie stays out of first-load JS.
import type { Tile } from "@trailaroo/core/tile-cover";
import Dexie, { type EntityTable } from "dexie";
import * as z from "zod/mini";
import { type KeptTrail, trailSchema } from "../recorder/kept-trails";

/** The trail's OSM number, which ends its address. */
export const osmIdOf = (slug: string) => Number(/(?:^|-)(\d+)$/.exec(slug)?.[1]);

export type MapFile = "basemap" | "terrain";
/** The last zoom level each map file holds. */
export const MAX_ZOOM: Record<MapFile, number> = { basemap: 14, terrain: 11 };

/** What one copy of a trail needs. `basemap` and `terrain` are the map files' ETags: the version its tiles came from. */
export type Pack = { basemap: string; terrain: string; tiles: string[]; files: string[]; trail: KeptTrail; bytes: number; at: number };
/** A copy still being fetched. It has `html`, the trail page waiting to be put in place, only once every piece is stored. */
export type Pending = Pack & { html?: string };
export type Stop = "paused" | "failed" | "no-room";
/** `after`: the clear mark (clear-mark.ts) that was waiting when it was asked for, which isn't about it. Missing if there was none, or from the first release. */
export type Download = { osmId: number; slug: string; name: string; active?: Pack; pending?: Pending; stop?: Stop; broken?: boolean; unlisted?: boolean; newerMap?: boolean; addedAt: number; after?: number };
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

/** Goes up with every change to the tables. Older kept pages then leave clearing to the newer code (`isNewer`). */
const VERSION = 1;

export function openDownloads(name = "trailaroo-offline"): DownloadsDb {
  const db = new Dexie(name) as DownloadsDb;
  db.version(VERSION).stores({ downloads: "osmId, slug", tiles: "key", headers: "key" });
  return db;
}

/**
 * Whether a later release has changed the phone's database, so it may hold things this code doesn't know about. Only once
 * it's open. `db.verno` can't say: it stays at this code's own version. The browser's number is Dexie's times ten.
 */
export const isNewer = (db: DownloadsDb): boolean => db.backendDB().version > VERSION * 10;

const packSchema = z.object({ basemap: z.string(), terrain: z.string(), tiles: z.array(z.string()), files: z.array(z.string()), trail: trailSchema, bytes: z.number(), at: z.number() });
const downloadSchema = z.object({
  osmId: z.number(),
  slug: z.string(),
  name: z.string(),
  active: z.optional(packSchema),
  pending: z.optional(z.extend(packSchema, { html: z.optional(z.string()) })),
  stop: z.optional(z.enum(["paused", "failed", "no-room"])),
  broken: z.optional(z.boolean()),
  unlisted: z.optional(z.boolean()),
  newerMap: z.optional(z.boolean()),
  addedAt: z.number(),
  after: z.optional(z.number()),
});

/** Every download that can be read. `damaged`: how many others can't, so nobody knows which pieces they use. */
export async function readDownloads(db: DownloadsDb): Promise<{ rows: Download[]; damaged: number }> {
  const read = (await db.downloads.toArray()).map((row) => downloadSchema.safeParse(row));
  return { rows: read.flatMap((r) => (r.success ? [r.data] : [])), damaged: read.filter((r) => !r.success).length };
}
export async function readDownload(db: DownloadsDb, osmId: number): Promise<Download | undefined> {
  return downloadSchema.safeParse(await db.downloads.get(osmId)).data;
}
