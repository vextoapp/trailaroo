/**
 * Gives each trail in packages/core/data/trails.json the fire weather districts its route runs through.
 * The NSW RFS defines each district as a list of councils (FIRE_DISTRICT_COUNCILS in packages/core/src/fire.ts,
 * from rfs.nsw.gov.au/feeds/fdrToban.xml, CC BY 3.0 AU); council boundaries are OpenStreetMap admin_level=6
 * areas from the region extract trails.ts writes. The ACT is one area, from its state border. Runs in pnpm data:trails.
 */
import { execFileSync } from "node:child_process";
import { createReadStream, readFileSync, writeFileSync } from "node:fs";
import { createInterface } from "node:readline";
import { z } from "zod";
import { sampleLine } from "../../packages/core/src/elevation";
import { councilKey, districtsFor, districtsForCouncil, FIRE_DISTRICT_COUNCILS, type FireDistrict } from "../../packages/core/src/fire";
import type { Position } from "../../packages/core/src/geo";
import { ACTIVE_REGION } from "../../packages/core/src/regions";
import { trailFileSchema } from "../../packages/core/src/trail";

const FILE = "packages/core/data/trails.json";
const EXTRACT = `.data/${ACTIVE_REGION.id}.osm.pbf`;
const COUNCILS = ".data/councils.geojsonseq";
const STATES = ".data/states.geojson";
const FEED = "https://www.rfs.nsw.gov.au/feeds/fdrToban.xml";
const STEP_M = 100;
/** Feed councils with no OSM area under that name: merged away (Kogarah is in Georges River), split or renamed (ALIASES in fire.ts). */
const NO_AREA = new Set(["Kogarah", "Northern parts of Murrumbidgee", "Southern parts of Murrumbidgee", "Nambucca"]);

const ring = z.array(z.tuple([z.number(), z.number()]));
const geometrySchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("Polygon"), coordinates: z.array(ring) }),
  z.object({ type: z.literal("MultiPolygon"), coordinates: z.array(z.array(ring)) }),
]);
const featureSchema = z.object({ properties: z.record(z.string(), z.unknown()), geometry: geometrySchema });
const polygonsOf = (g: z.infer<typeof geometrySchema>): Position[][][] => (g.type === "Polygon" ? [g.coordinates] : g.coordinates);

type Area = { name: FireDistrict; polygons: Position[][][]; bbox: [number, number, number, number] };
const boxOf = (polygons: Position[][][]): Area["bbox"] => {
  let w = 180, s = 90, e = -180, n = -90;
  for (const [x, y] of polygons.flat(2)) { w = Math.min(w, x); e = Math.max(e, x); s = Math.min(s, y); n = Math.max(n, y); }
  return [w, s, e, n];
};

/** Warns when the live feed's districts or councils differ from the snapshot; fails only on a real difference. */
async function checkFeed() {
  let xml: string;
  try {
    const res = await fetch(FEED, { headers: { "User-Agent": "TrailarooDataPipeline/0.1 (https://github.com/vextoapp/trailaroo)" }, signal: AbortSignal.timeout(30_000) });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    xml = await res.text();
  } catch (e) {
    console.warn(`Couldn't read the RFS feed to check the district list (${e}); using the snapshot.`);
    return;
  }
  const tag = (block: string, name: string) => block.match(new RegExp(`<${name}>([^<]*)</${name}>`))?.[1]?.trim() ?? "";
  const live = Object.fromEntries(
    [...xml.matchAll(/<District>([\s\S]*?)<\/District>/g)].map(([, block = ""]) => [
      tag(block, "Name"),
      tag(block, "Councils").split(";").map((c) => c.trim()).filter(Boolean),
    ]),
  );
  if (JSON.stringify(live) !== JSON.stringify(FIRE_DISTRICT_COUNCILS)) {
    throw new Error(`The RFS feed's districts or councils changed. Update FIRE_DISTRICT_COUNCILS in packages/core/src/fire.ts:\n${JSON.stringify(live, null, 1)}`);
  }
}

async function loadAreas(): Promise<Area[]> {
  execFileSync("osmium", ["tags-filter", EXTRACT, "r/admin_level=6", "-o", ".data/councils.osm.pbf", "--overwrite"], { stdio: "inherit" });
  execFileSync("osmium", ["export", ".data/councils.osm.pbf", "-f", "geojsonseq", "--geometry-types=polygon", "-o", COUNCILS, "--overwrite"], { stdio: "inherit" });
  const areas: Area[] = [];
  const matched = new Set<string>();
  for await (const raw of createInterface({ input: createReadStream(COUNCILS) })) {
    const line = (raw.startsWith("\u001e") ? raw.slice(1) : raw).trim();
    if (!line) continue;
    const f = featureSchema.parse(JSON.parse(line));
    const name = typeof f.properties.name === "string" ? f.properties.name : "";
    const districts = districtsForCouncil(name);
    if (!districts.length) continue;
    matched.add(councilKey(name));
    const polygons = polygonsOf(f.geometry);
    for (const d of districts) areas.push({ name: d, polygons, bbox: boxOf(polygons) });
  }
  const missing = Object.values(FIRE_DISTRICT_COUNCILS).flat().filter((c: string) => !NO_AREA.has(c) && !matched.has(c));
  if (missing.length) throw new Error(`No OpenStreetMap council area for: ${missing.join(", ")}. Add an alias in packages/core/src/fire.ts.`);

  const states = z.object({ features: z.array(featureSchema) }).parse(JSON.parse(readFileSync(STATES, "utf8")));
  const act = states.features.find((f) => f.properties.admin_level === "4" && f.properties.name === "Australian Capital Territory");
  if (!act) throw new Error(`No ACT border in ${STATES}`);
  const actPolygons = polygonsOf(act.geometry);
  areas.push({ name: "ACT", polygons: actPolygons, bbox: boxOf(actPolygons) });
  return areas;
}

async function main() {
  await checkFeed();
  const areas = await loadAreas();
  const file = trailFileSchema.parse(JSON.parse(readFileSync(FILE, "utf8")));
  const without: string[] = [];
  for (const trail of file.trails) {
    const [w, s, e, n] = trail.bbox;
    const near = areas.filter((a) => a.bbox[0] <= e && a.bbox[2] >= w && a.bbox[1] <= n && a.bbox[3] >= s);
    const samples = trail.lines.flatMap((l) => sampleLine(l, STEP_M).map((x) => x.at));
    const found = districtsFor(samples, near);
    if (found.length) trail.fireDistricts = found as [FireDistrict, ...FireDistrict[]];
    else { delete trail.fireDistricts; without.push(trail.name); }
  }
  writeFileSync(FILE, `${JSON.stringify(trailFileSchema.parse(file))}\n`);
  console.log(`Fire weather districts on ${file.trails.length - without.length} of ${file.trails.length} trails. Without: ${without.join("; ") || "none"}`);
}

main().catch((e) => { console.error(e); process.exit(1); });
