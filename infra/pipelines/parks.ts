/**
 * Tags each trail in packages/core/data/trails.json with the protected area most of its route runs
 * through, from CAPAD 2024 terrestrial (© Commonwealth of Australia, DCCEEW, CC BY 4.0).
 * Needs .data/capad/capad-2024-terrestrial.geojson (download link in SPEC > Open data sources).
 * Privately governed areas are left out, so landholders' names never appear. Runs in pnpm data:trails.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { sampleLine } from "../../packages/core/src/elevation";
import { inMultiPolygon } from "../../packages/core/src/geo";
import { trailFileSchema } from "../../packages/core/src/trail";
import { loadParks } from "./capad";

const FILE = "packages/core/data/trails.json";
const STEP_M = 100;
const MIN_SHARE = 0.4; // the park holding the most of the route, if it holds at least 40% (trails often start outside the boundary)

async function main() {
  const parks = await loadParks();
  const file = trailFileSchema.parse(JSON.parse(readFileSync(FILE, "utf8")));
  let tagged = 0;
  for (const trail of file.trails) {
    const points = trail.lines.flatMap((l) => sampleLine(l, STEP_M).map((s) => s.at));
    const counts = new Map<string, number>();
    for (const [x, y] of points) {
      for (const park of parks) {
        const [w, s, e, n] = park.bbox;
        if (x < w || x > e || y < s || y > n || !inMultiPolygon([x, y], park.polygons)) continue;
        counts.set(park.name, (counts.get(park.name) ?? 0) + 1);
      }
    }
    const [best, count] = [...counts].sort((a, b) => b[1] - a[1])[0] ?? [];
    if (best && count && count / points.length >= MIN_SHARE) { trail.park = best; tagged++; }
    else delete trail.park;
  }
  writeFileSync(FILE, `${JSON.stringify(trailFileSchema.parse(file))}\n`);
  console.log(`${parks.length} protected areas; ${tagged} of ${file.trails.length} trails are mostly inside one.`);
}

main().catch((e) => { console.error(e); process.exit(1); });
