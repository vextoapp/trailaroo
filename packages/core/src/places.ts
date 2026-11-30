/**
 * The place list for unified search: towns and suburbs, parks, peaks, lakes, waterfalls and lookouts in the
 * active region. Built by `pnpm data:trails` into packages/core/data/places.json, which the browser loads the
 * first time search is used (never in first-load code). Data © OpenStreetMap contributors (ODbL) and CAPAD (CC BY 4.0).
 */
import { z } from "zod";
import { distanceM } from "./geo";
import { PLACE_KINDS } from "./place-kinds";

export const placeKindSchema = z.enum(PLACE_KINDS);
export type PlaceKind = z.infer<typeof placeKindSchema>;

const lon = z.number().min(-180).max(180);
const lat = z.number().min(-90).max(90);
/** The stored copy in apps/web/lib/recent.ts (zod/mini) has the same shape; change both together. */
/** [name, kind, lon, lat], plus [west, south, east, north] for parks so the map can fit the whole park. Tuples keep the file small. */
export const placeSchema = z.union([
  z.tuple([z.string().min(1), placeKindSchema, lon, lat]),
  z.tuple([z.string().min(1), placeKindSchema, lon, lat, z.tuple([lon, lat, lon, lat])]),
]);
export type Place = z.infer<typeof placeSchema>;

export const placeFileSchema = z.object({ builtAt: z.iso.date(), licence: z.literal("ODbL-1.0"), places: z.array(placeSchema) });
export type PlaceFile = z.infer<typeof placeFileSchema>;

/** OSM tags → place kind. Parks come from CAPAD instead, named like trail.park. Unnamed features aren't places. */
export function placeKind(t: Record<string, string>): Exclude<PlaceKind, "park"> | undefined {
  if (!t.name?.trim()) return undefined;
  if (t.place === "city" || t.place === "town" || t.place === "suburb" || t.place === "village") return "place";
  if (t.natural === "peak") return "peak";
  if (t.natural === "water" && (t.water === "lake" || t.water === "reservoir")) return "lake";
  if (t.waterway === "waterfall" || t.natural === "waterfall") return "waterfall";
  if (t.tourism === "viewpoint") return "lookout";
  return undefined;
}

/** The same name and kind within this distance is one place mapped twice. */
const SAME_PLACE_M = 1000;

/** Drops repeats of a name and kind within 1 km, keeping the first. */
export function dedupePlaces(places: Place[]): Place[] {
  const kept = new Map<string, Place[]>();
  return places.filter((p) => {
    const key = `${p[0]}|${p[1]}`;
    const same = kept.get(key) ?? [];
    if (same.some((q) => distanceM([q[2], q[3]], [p[2], p[3]]) < SAME_PLACE_M)) return false;
    kept.set(key, [...same, p]);
    return true;
  });
}
