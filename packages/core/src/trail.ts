import { z } from "zod";
import { poiSchema, sightSchema } from "./features";
import { FIRE_DISTRICTS } from "./fire";
import { trailTagSchema } from "./suitability";
import { surfaceRunSchema } from "./surface";

const position = z.tuple([z.number().min(-180).max(180), z.number().min(-90).max(90)]);

/** Activity families (SPEC > Activities). M1 imports foot and bike routes. */
export const familySchema = z.enum(["foot", "bike"]);
export type Family = z.infer<typeof familySchema>;

/** The few OSM tags later steps use for difficulty and route type. */
const osmTagsSchema = z
  .object({ sac_scale: z.string(), mtb_scale: z.string(), surface: z.string(), roundtrip: z.string() })
  .partial();

/** Elevation stats from Mapterhorn terrain (pnpm data:trails, step 2). Metres. */
export const statsSchema = z.object({
  gainM: z.number().int().nonnegative(),
  lossM: z.number().int().nonnegative(),
  minM: z.number().int(),
  maxM: z.number().int(),
  routeType: z.enum(["loop", "one-way"]),
  /** 120 elevations evenly spaced along the route, for the profile chart. */
  profile: z.array(z.number().int()).min(2),
});
export type TrailStats = z.infer<typeof statsSchema>;

/** A trail as stored in the seed file. Validated with Zod whenever it's read. */
export const trailSchema = z.object({
  id: z.uuid({ version: "v7" }),
  slug: z.string().regex(/^[a-z0-9-]+$/),
  osmId: z.number().int().positive(),
  name: z.string().min(1),
  family: familySchema,
  lengthM: z.number().positive(),
  start: position,
  bbox: z.tuple([z.number(), z.number(), z.number(), z.number()]),
  from: z.string().optional(),
  to: z.string().optional(),
  network: z.string().optional(),
  operator: z.string().optional(),
  description: z.string().optional(),
  website: z.url().optional(),
  osmTags: osmTagsSchema.optional(),
  stats: statsSchema.optional(),
  /** The protected area most of the route runs through (CAPAD 2024, CC BY 4.0). */
  park: z.string().optional(),
  /** NSW RFS fire weather districts (or "ACT") the route runs through; the app shows the worst rating. */
  fireDistricts: z.array(z.enum(FIRE_DISTRICTS)).min(1).optional(),
  /** Surface along the full-resolution route, metres from the start (OSM way `surface`, else the route's). */
  surface: z.array(surfaceRunSchema).min(1).optional(),
  /** Feature and suitability tags, each with its evidence. Absent means unknown, never "no". */
  tags: z.array(trailTagSchema).min(1).optional(),
  /** Water, toilets, parking, shelters and viewpoints within 200 m, in order along the route (OSM). */
  pois: z.array(poiSchema).min(1).optional(),
  /** Up to 6 named peaks, waterfalls, viewpoints, historic sites and caves within 300 m (OSM, Wikidata). */
  sights: z.array(sightSchema).min(1).optional(),
  /** Simplified for display; lengthM is measured on the full geometry. */
  lines: z.array(z.array(position).min(2)).min(1),
});
export type Trail = z.infer<typeof trailSchema>;

export const trailFileSchema = z.object({
  importedAt: z.iso.date(),
  source: z.string(),
  licence: z.literal("ODbL-1.0"),
  trails: z.array(trailSchema),
});
export type TrailFile = z.infer<typeof trailFileSchema>;

/** When a trail was first seen: the UUIDv7 id's timestamp (its first 48 bits), in epoch milliseconds. */
export const firstSeenMs = (id: string): number => Number.parseInt(id.replace(/-/g, "").slice(0, 12), 16);

/** URL-safe slug from a trail name and its OSM id, e.g. "mt-ainslie-summit-1234". */
export function slugify(name: string, osmId: number): string {
  const base = name
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/&/g, " and ")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60)
    .replace(/-+$/, "");
  return base ? `${base}-${osmId}` : String(osmId);
}

/** "Namadgi" + "National Park" → "Namadgi National Park". Drops CAPAD's internal zone prefixes. */
export function parkName(name: string, type: string): string {
  const kind = type.replace(/^CCA Zone \d /, "").replace(/ \(Commonwealth\)$/, "");
  if (/gazettal in progress|botanic gardens/i.test(kind) || name.toLowerCase().includes(kind.toLowerCase())) return name;
  return `${name} ${kind}`;
}

/**
 * Commons licence codes (imageinfo extmetadata `License`) we can show: CC BY, CC BY-SA
 * (any version, including ported ones like cc-by-3.0-au), CC0 and public domain.
 */
export function isOpenPhotoLicence(code: string): boolean {
  return /^(cc-by(-sa)?-\d(\.\d)?(-[a-z]{2})?|cc0|pd)$/.test(code.trim().toLowerCase());
}

/** [lon, lat] from Commons' GPSLatitude and GPSLongitude metadata, rounded to 6 decimals; undefined if either is missing or invalid. */
export function photoPosition(lat: string, lon: string): [number, number] | undefined {
  if (!lat.trim() || !lon.trim()) return undefined;
  const y = Number(lat), x = Number(lon);
  if (!Number.isFinite(x) || !Number.isFinite(y) || Math.abs(y) > 90 || Math.abs(x) > 180) return undefined;
  return [Math.round(x * 1e6) / 1e6, Math.round(y * 1e6) / 1e6];
}

/** A picked trail photo, stored in packages/core/data/trail-photos.json by `pnpm data:photos --apply`. */
export const trailPhotoSchema = z.object({
  /** Key in the tiles bucket, served at TILES_URL/<file>. Named after the trail and the photo, so a new pick gets a new name. */
  file: z.string().regex(/^photos\/\d+-[0-9a-f]{8}\.jpg$/),
  /** The "File:…" page on Wikimedia Commons the image is built from. */
  commonsTitle: z.string().startsWith("File:"),
  title: z.string().min(1),
  author: z.string().min(1),
  licence: z.string().min(1),
  /** Public-domain images have no licence page. */
  licenceUrl: z.url().optional(),
  sourceUrl: z.url(),
  /** Where the photo was taken (Commons GPS metadata), for its pin on the trail map. */
  at: position,
});
export type TrailPhoto = z.infer<typeof trailPhotoSchema>;

/** Photos by OSM relation id (stable when a trail is renamed), best first, at most three per trail. */
export const trailPhotosSchema = z.record(z.string().regex(/^\d+$/), z.array(trailPhotoSchema).max(3));
export type TrailPhotos = z.infer<typeof trailPhotosSchema>;
