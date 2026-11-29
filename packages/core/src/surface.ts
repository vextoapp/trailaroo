import { z } from "zod";
import { distanceM, type Position } from "./geo";

/** Surface classes shown on the trail page (thresholds in SPEC > Models in use). */
export const surfaceKindSchema = z.enum(["sealed", "gravel", "dirt", "unknown"]);
export type SurfaceKind = z.infer<typeof surfaceKindSchema>;
/** A stretch of the route with one surface: metres from the start, across all lines in order. */
export const surfaceRunSchema = z.tuple([surfaceKindSchema, z.number().int().nonnegative(), z.number().int().nonnegative()]);
export type SurfaceRun = z.infer<typeof surfaceRunSchema>;

const KINDS: Record<string, SurfaceKind> = {
  asphalt: "sealed", concrete: "sealed", "concrete:plates": "sealed", "concrete:lanes": "sealed", paved: "sealed",
  paving_stones: "sealed", sett: "sealed", wood: "sealed", metal: "sealed", metal_grid: "sealed", chipseal: "sealed",
  gravel: "gravel", fine_gravel: "gravel", compacted: "gravel", pebblestone: "gravel",
  dirt: "dirt", earth: "dirt", ground: "dirt", grass: "dirt", mud: "dirt", sand: "dirt", unpaved: "dirt", rock: "dirt",
};

/** OSM `surface` value → class. Multiple values ("a;b") and anything unlisted are unknown, never guessed. */
export function surfaceKind(osm?: string): SurfaceKind {
  const key = osm?.trim().toLowerCase();
  return (key && Object.hasOwn(KINDS, key) && KINDS[key]) || "unknown";
}

/** Runs of equal surface along the route, from a per-segment classifier. Whole metres. */
export function surfaceRuns(lines: Position[][], kindOf: (a: Position, b: Position) => SurfaceKind): SurfaceRun[] {
  const runs: [SurfaceKind, number, number][] = [];
  let at = 0;
  for (const line of lines) {
    for (let i = 1; i < line.length; i++) {
      const a = line[i - 1] as Position, b = line[i] as Position;
      const end = at + distanceM(a, b);
      const kind = kindOf(a, b);
      const last = runs.at(-1);
      if (last?.[0] === kind) last[2] = end;
      else runs.push([kind, at, end]);
      at = end;
    }
  }
  return runs.map(([kind, from, to]) => [kind, Math.round(from), Math.round(to)]);
}

/** Metres of each surface class. */
export function surfaceBreakdown(runs: SurfaceRun[]): Record<SurfaceKind, number> {
  const out: Record<SurfaceKind, number> = { sealed: 0, gravel: 0, dirt: 0, unknown: 0 };
  for (const [kind, from, to] of runs) out[kind] += to - from;
  return out;
}
