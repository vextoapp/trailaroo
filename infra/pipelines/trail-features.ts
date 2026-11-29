/**
 * Adds points of interest, top sights and feature tags to packages/core/data/trails.json, from OpenStreetMap
 * features near each route (the region extract trails.ts writes). Thresholds are in packages/core/src/features.ts
 * and SPEC > Open data sources > Models in use. Runs in pnpm data:trails, after trails.ts.
 * Data © OpenStreetMap contributors, ODbL 1.0.
 */
import { execFileSync } from "node:child_process";
import { createReadStream, readFileSync, writeFileSync } from "node:fs";
import { createInterface } from "node:readline";
import { featureTag, type MappedFeature, mergeTags, nearbyTags, parseFeatureLine, poiKind, poisFor, sightKind, sightsFor } from "../../packages/core/src/features";
import { ACTIVE_REGION } from "../../packages/core/src/regions";
import { trailFileSchema } from "../../packages/core/src/trail";

const FILE = "packages/core/data/trails.json";
const EXTRACT = `.data/${ACTIVE_REGION.id}.osm.pbf`;
const FILTERED = ".data/features.osm.pbf";
const EXPORT = ".data/features.geojsonseq";
/** Features further than this from a trail's bounding box can't matter (the largest radius is 300 m). */
const BUFFER_DEG = 0.005;
const FILTERS = [
  "n/amenity=drinking_water,toilets,shelter",
  "n/man_made=water_tap",
  "nwr/amenity=parking",
  "nwr/tourism=viewpoint",
  "nwr/natural=peak,waterfall,cave_entrance,water,beach,wood",
  "nwr/waterway=waterfall",
  "w/waterway=river",
  "nwr/historic",
  "nwr/leisure=playground",
  "nwr/landuse=forest",
];

type Box = [number, number, number, number];
const overlaps = (a: Box, b: Box) => a[0] <= b[2] && a[2] >= b[0] && a[1] <= b[3] && a[3] >= b[1];
function boxOf(f: MappedFeature): Box {
  const g = f.geometry;
  const pts = g.type === "point" ? [g.at] : g.type === "lines" ? g.lines.flat() : g.polygons.flat(2);
  let w = 180, s = 90, e = -180, n = -90;
  for (const [x, y] of pts) { w = Math.min(w, x); e = Math.max(e, x); s = Math.min(s, y); n = Math.max(n, y); }
  return [w, s, e, n];
}
const relevant = (t: Record<string, string>) => !!(poiKind(t) || sightKind(t) || featureTag(t) || t.leisure === "playground");

async function main() {
  const started = Date.now();
  const file = trailFileSchema.parse(JSON.parse(readFileSync(FILE, "utf8")));
  const boxes = file.trails.map((t): Box => [t.bbox[0] - BUFFER_DEG, t.bbox[1] - BUFFER_DEG, t.bbox[2] + BUFFER_DEG, t.bbox[3] + BUFFER_DEG]);

  execFileSync("osmium", ["tags-filter", EXTRACT, ...FILTERS, "-o", FILTERED, "--overwrite"], { stdio: "inherit" });
  execFileSync("osmium", ["export", FILTERED, "-f", "geojsonseq", "--add-unique-id=type_id", "-o", EXPORT, "--overwrite"], { stdio: "inherit" });

  // The export is large (mostly forest outlines across the state): stream it and keep only features near a trail.
  const near: { f: MappedFeature; box: Box }[] = [];
  for await (const line of createInterface({ input: createReadStream(EXPORT) })) {
    const f = parseFeatureLine(line);
    if (!f || !relevant(f.tags)) continue;
    const box = boxOf(f);
    if (boxes.some((b) => overlaps(b, box))) near.push({ f, box });
  }
  console.log(`${near.length} mapped features near trails.`);

  const counts: Record<string, number> = {};
  for (const [i, trail] of file.trails.entries()) {
    const box = boxes[i] as Box;
    const features = near.filter((n) => overlaps(box, n.box)).map((n) => n.f);
    const pois = poisFor(trail.lines, features);
    const sights = sightsFor(trail.lines, features);
    const tags = mergeTags(trail.tags ?? [], nearbyTags(trail.lines, trail.start, features));
    if (pois.length) trail.pois = pois; else delete trail.pois;
    if (sights.length) trail.sights = sights; else delete trail.sights;
    if (tags.length) trail.tags = tags; else delete trail.tags;
    for (const t of tags) counts[t.tag] = (counts[t.tag] ?? 0) + 1;
    counts["(with POIs)"] = (counts["(with POIs)"] ?? 0) + (pois.length ? 1 : 0);
    counts["(with sights)"] = (counts["(with sights)"] ?? 0) + (sights.length ? 1 : 0);
  }
  writeFileSync(FILE, `${JSON.stringify(trailFileSchema.parse(file))}\n`);
  console.log(`Trails per tag (of ${file.trails.length}):`, counts, `in ${Math.round((Date.now() - started) / 1000)} s`);
}

main().catch((e) => { console.error(e); process.exit(1); });
