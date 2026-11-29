/**
 * CAPAD 2024 terrestrial protected areas for the active region (© Commonwealth of Australia, DCCEEW, CC BY 4.0),
 * shared by parks.ts and places.ts. Needs .data/capad/capad-2024-terrestrial.geojson (download link in SPEC >
 * Open data sources). Privately governed areas and wilderness zones are left out, so landholders' names never appear.
 */
import { createReadStream } from "node:fs";
import { createInterface } from "node:readline";
import { z } from "zod";
import type { Position } from "../../packages/core/src/geo";
import { ACTIVE_REGION } from "../../packages/core/src/regions";
import { parkName } from "../../packages/core/src/trail";

const CAPAD = ".data/capad/capad-2024-terrestrial.geojson";

// Region states use full names; CAPAD uses codes.
const STATE_CODES: Record<string, string> = { "New South Wales": "NSW", "Australian Capital Territory": "ACT", "Jervis Bay Territory": "JBT" };

const featureSchema = z.object({
  properties: z.object({ NAME: z.string(), TYPE: z.string(), STATE: z.string(), GOVERNANCE: z.string().nullable() }),
  geometry: z.discriminatedUnion("type", [
    z.object({ type: z.literal("Polygon"), coordinates: z.array(z.array(z.tuple([z.number(), z.number()]))) }),
    z.object({ type: z.literal("MultiPolygon"), coordinates: z.array(z.array(z.array(z.tuple([z.number(), z.number()])))) }),
  ]),
});

export type Park = { name: string; polygons: Position[][][]; bbox: [number, number, number, number] };

export async function loadParks(): Promise<Park[]> {
  const states = new Set(ACTIVE_REGION.states.map((s) => STATE_CODES[s] ?? s));
  const parks: Park[] = [];
  // The file has one feature per line; stream it rather than parse 350 MB at once.
  for await (const raw of createInterface({ input: createReadStream(CAPAD) })) {
    const line = raw.trim().replace(/,$/, "");
    if (!line.startsWith('{"type":"Feature"')) continue;
    const f = featureSchema.parse(JSON.parse(line));
    const p = f.properties;
    if (!states.has(p.STATE) || p.GOVERNANCE === "P" || p.TYPE === "Wilderness Zone") continue;
    const polygons = f.geometry.type === "Polygon" ? [f.geometry.coordinates] : f.geometry.coordinates;
    let w = 180, s = 90, e = -180, n = -90;
    for (const [x, y] of polygons.flat(2)) { w = Math.min(w, x); e = Math.max(e, x); s = Math.min(s, y); n = Math.max(n, y); }
    parks.push({ name: parkName(p.NAME, p.TYPE), polygons, bbox: [w, s, e, n] });
  }
  return parks;
}
