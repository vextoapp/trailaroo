/**
 * Writes packages/core/data/places.json, the place list for unified search: named towns and suburbs, peaks,
 * lakes, waterfalls and lookouts in the active region from OpenStreetMap (ODbL), plus parks from CAPAD 2024
 * (CC BY 4.0), named exactly as trail.park is. Runs in pnpm data:trails, after trails.ts (which writes the
 * region extract and state borders this reads).
 */
import { execFileSync } from "node:child_process";
import { createReadStream, readFileSync, statSync, writeFileSync } from "node:fs";
import { createInterface } from "node:readline";
import { gzipSync } from "node:zlib";
import { z } from "zod";
import { parseFeatureLine } from "../../packages/core/src/features";
import { inMultiPolygon, type Position } from "../../packages/core/src/geo";
import { dedupePlaces, type Place, type PlaceKind, placeFileSchema, placeKind } from "../../packages/core/src/places";
import { ACTIVE_REGION } from "../../packages/core/src/regions";
import { loadParks } from "./capad";

const OUT = "packages/core/data/places.json";
const EXTRACT = `.data/${ACTIVE_REGION.id}.osm.pbf`;
const PBF = ".data/australia-latest.osm.pbf";
const STATES = ".data/states.geojson";
const FILTERED = ".data/places.osm.pbf";
const EXPORT = ".data/places.geojsonseq";
/** Gzipped size the browser downloads the first time search is used (design: about 100–200 KB). */
const MAX_GZIP_BYTES = 200 * 1024;

const round5 = (v: number) => Math.round(v * 1e5) / 1e5;
const KIND_ORDER: readonly PlaceKind[] = ["place", "park", "peak", "lake", "waterfall", "lookout"];

const statesSchema = z.object({
  features: z.array(z.object({ properties: z.object({ name: z.string().optional(), admin_level: z.string().optional() }), geometry: z.object({ type: z.string(), coordinates: z.unknown() }) })),
});
function regionShapes(): Position[][][][] {
  return statesSchema
    .parse(JSON.parse(readFileSync(STATES, "utf8")))
    .features.filter((f) => f.properties.admin_level === "4" && ACTIVE_REGION.states.includes(f.properties.name ?? "") && f.geometry.type === "MultiPolygon")
    .map((f) => f.geometry.coordinates as Position[][][]);
}

async function main() {
  const shapes = regionShapes();
  const inRegion = (p: Position) => shapes.some((s) => inMultiPolygon(p, s));
  execFileSync("osmium", ["tags-filter", EXTRACT, "nwr/place=city,town,suburb,village", "nwr/natural=peak,water,waterfall", "nwr/waterway=waterfall", "nwr/tourism=viewpoint", "-o", FILTERED, "--overwrite"], { stdio: "inherit" });
  execFileSync("osmium", ["export", FILTERED, "-f", "geojsonseq", "--add-unique-id=type_id", "-o", EXPORT, "--overwrite"], { stdio: "inherit" });

  const osm: Place[] = [];
  for await (const line of createInterface({ input: createReadStream(EXPORT) })) {
    const f = parseFeatureLine(line);
    const kind = f && placeKind(f.tags);
    if (!f || !kind) continue;
    const g = f.geometry;
    // Towns and suburbs are mapped as a node and often again as a boundary area; the node is the place itself.
    if (kind === "place" && g.type !== "point") continue;
    // A point, or the middle of an area's outline (closing point left out). Lines (e.g. a mapped waterfall edge) use their vertices.
    const pts = g.type === "point" ? [g.at] : g.type === "lines" ? g.lines.flat() : (g.polygons[0]?.[0] ?? []).slice(0, -1);
    if (!pts.length) continue;
    const at: Position = [pts.reduce((s, p) => s + p[0], 0) / pts.length, pts.reduce((s, p) => s + p[1], 0) / pts.length];
    if (inRegion(at)) osm.push([(f.tags.name as string).trim(), kind, round5(at[0]), round5(at[1])]);
  }

  // CAPAD stores a park in several pieces; merge them by name into one box.
  const parkBoxes = new Map<string, [number, number, number, number]>();
  for (const p of await loadParks()) {
    const b = parkBoxes.get(p.name);
    parkBoxes.set(p.name, b ? [Math.min(b[0], p.bbox[0]), Math.min(b[1], p.bbox[1]), Math.max(b[2], p.bbox[2]), Math.max(b[3], p.bbox[3])] : p.bbox);
  }
  const parks: Place[] = [...parkBoxes].map(([name, [w, s, e, n]]) => [name, "park", round5((w + e) / 2), round5((s + n) / 2), [round5(w), round5(s), round5(e), round5(n)]]);

  const places = dedupePlaces(
    [...osm, ...parks].sort((a, b) => KIND_ORDER.indexOf(a[1]) - KIND_ORDER.indexOf(b[1]) || a[0].localeCompare(b[0], "en") || a[2] - b[2] || a[3] - b[3]),
  );
  const builtAt = new Date(statSync(PBF).mtime).toISOString().slice(0, 10);
  const json = `${JSON.stringify(placeFileSchema.parse({ builtAt, licence: "ODbL-1.0", places }))}\n`;
  const gzip = gzipSync(json).length;
  const counts = Object.fromEntries(KIND_ORDER.map((k) => [k, places.filter((p) => p[1] === k).length]));
  console.log(`${places.length} places`, counts, `${(json.length / 1024).toFixed(0)} KB, ${(gzip / 1024).toFixed(0)} KB gzipped`);
  if (gzip > MAX_GZIP_BYTES) throw new Error(`places.json is ${(gzip / 1024).toFixed(0)} KB gzipped, over the ${MAX_GZIP_BYTES / 1024} KB budget.`);
  writeFileSync(OUT, json);
}

main().catch((e) => { console.error(e); process.exit(1); });
