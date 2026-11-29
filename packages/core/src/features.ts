/**
 * Points of interest, top sights and feature tags from OpenStreetMap features near a route.
 * Thresholds are in SPEC > Open data sources > Models in use.
 */
import { z } from "zod";
import { sampleLine } from "./elevation";
import { distanceM, inMultiPolygon, nearestOnLines, type Position } from "./geo";
import type { Evidence, TagKind, TrailTag } from "./suitability";

export const POI_RADIUS_M = 200;
/** A second POI of the same kind this close to one already kept is the same place mapped twice, or clutter. */
export const POI_MERGE_M = 50;
export const TAG_RADIUS_M = 200;
export const SIGHT_RADIUS_M = 300;
export const MAX_SIGHTS = 6;
export const PLAYGROUND_FROM_START_M = 300;
export const FOREST_MIN_SHARE = 0.3;
const SAMPLE_STEP_M = 100;

type Tags = Record<string, string>;

/** An OSM feature as read from `osmium export`. `osm` is its type and id, like "n123" or "w45". */
export type MappedFeature = {
  tags: Tags;
  osm: string;
  geometry: { type: "point"; at: Position } | { type: "lines"; lines: Position[][] } | { type: "area"; polygons: Position[][][] };
};

const position = z.tuple([z.number(), z.number()]);
const exportedSchema = z.object({
  type: z.literal("Feature"),
  id: z.string().regex(/^[nwra]\d+$/),
  properties: z.record(z.string(), z.string()),
  geometry: z.discriminatedUnion("type", [
    z.object({ type: z.literal("Point"), coordinates: position }),
    z.object({ type: z.literal("LineString"), coordinates: z.array(position) }),
    z.object({ type: z.literal("MultiLineString"), coordinates: z.array(z.array(position)) }),
    z.object({ type: z.literal("Polygon"), coordinates: z.array(z.array(position)) }),
    z.object({ type: z.literal("MultiPolygon"), coordinates: z.array(z.array(z.array(position))) }),
  ]),
});

/** osmium names areas "a" + way id × 2 (closed ways) or relation id × 2 + 1 (multipolygons). */
function osmId(id: string): string {
  if (!id.startsWith("a")) return id;
  const n = Number(id.slice(1));
  return n % 2 ? `r${(n - 1) / 2}` : `w${n / 2}`;
}

/** One line of `osmium export -f geojsonseq --add-unique-id=type_id` (a leading record separator is allowed). */
export function parseFeatureLine(line: string): MappedFeature | undefined {
  const text = (line.startsWith("\u001e") ? line.slice(1) : line).trim();
  if (!text) return undefined;
  const f = exportedSchema.parse(JSON.parse(text));
  return { tags: f.properties, osm: osmId(f.id), geometry: toGeometry(f.geometry) };
}

function toGeometry(g: z.infer<typeof exportedSchema>["geometry"]): MappedFeature["geometry"] {
  switch (g.type) {
    case "Point": return { type: "point", at: g.coordinates };
    case "LineString": return { type: "lines", lines: [g.coordinates] };
    case "MultiLineString": return { type: "lines", lines: g.coordinates };
    case "Polygon": return { type: "area", polygons: [g.coordinates] };
    case "MultiPolygon": return { type: "area", polygons: g.coordinates };
  }
}

export const poiKindSchema = z.enum(["water", "toilets", "parking", "shelter", "viewpoint"]);
export type PoiKind = z.infer<typeof poiKindSchema>;
export function poiKind(t: Tags): PoiKind | undefined {
  if (t.amenity === "drinking_water" || t.man_made === "water_tap") return "water";
  if (t.amenity === "toilets" || t.amenity === "parking" || t.amenity === "shelter") return t.amenity;
  if (t.tourism === "viewpoint") return "viewpoint";
  return undefined;
}

const isHistoric = (t: Tags) => !!t.historic && t.historic !== "no" && t.historic !== "milestone" && t.historic !== "boundary_stone";
const isWaterfall = (t: Tags) => t.waterway === "waterfall" || t.natural === "waterfall";

export const sightKindSchema = z.enum(["peak", "waterfall", "viewpoint", "historic", "cave"]);
export type SightKind = z.infer<typeof sightKindSchema>;
/** Named things worth walking to. Unnamed ones aren't sights. */
export function sightKind(t: Tags): SightKind | undefined {
  if (!t.name?.trim()) return undefined;
  if (t.natural === "peak") return "peak";
  if (isWaterfall(t)) return "waterfall";
  if (t.tourism === "viewpoint") return "viewpoint";
  if (isHistoric(t)) return "historic";
  if (t.natural === "cave_entrance") return "cave";
  return undefined;
}

export type FeatureTagKind = Extract<TagKind, "views" | "waterfall" | "river" | "historic" | "cave" | "lake" | "beach" | "forest">;
export function featureTag(t: Tags): FeatureTagKind | undefined {
  if (t.tourism === "viewpoint") return "views";
  if (isWaterfall(t)) return "waterfall";
  if (t.waterway === "river") return "river";
  if (t.natural === "water" && (t.water === "lake" || t.water === "reservoir")) return "lake";
  if (t.natural === "beach") return "beach";
  if (t.natural === "wood" || t.landuse === "forest") return "forest";
  if (isHistoric(t)) return "historic";
  if (t.natural === "cave_entrance") return "cave";
  return undefined;
}

/** The OSM key=value that made the tag, for the app's "mapped in OpenStreetMap" line. */
function featureLabel(t: Tags): string {
  for (const [k, v] of [["tourism", "viewpoint"], ["waterway", "waterfall"], ["natural", "waterfall"], ["waterway", "river"], ["natural", "beach"], ["natural", "wood"], ["landuse", "forest"], ["natural", "cave_entrance"], ["leisure", "playground"]] as const) {
    if (t[k] === v) return `${k}=${v}`;
  }
  if (t.natural === "water" && t.water) return `water=${t.water}`;
  return `historic=${t.historic}`;
}

/** A feature's points: the point itself, its lines' vertices, or its polygons' outer rings. */
export function vertices(g: MappedFeature["geometry"]): Position[] {
  switch (g.type) {
    case "point": return [g.at];
    case "lines": return g.lines.flat();
    case "area": return g.polygons.flatMap((p) => p[0] ?? []);
  }
}

/** Where a feature sits: the point itself, the average of its line vertices, or of its first outline. */
export function middle(g: MappedFeature["geometry"]): Position {
  const pts = g.type === "area" ? (g.polygons[0]?.[0] ?? []).slice(0, -1) : vertices(g); // a ring repeats its first point
  const n = Math.max(1, pts.length);
  return [pts.reduce((s, p) => s + p[0], 0) / n, pts.reduce((s, p) => s + p[1], 0) / n];
}

/** Nearest approach between a feature and the route. Areas the route enters count as 0 m. */
function nearest(f: MappedFeature, lines: Position[][], samples: Sample[]): { distM: number; atM: number } {
  if (f.geometry.type === "area") {
    const polygons = f.geometry.polygons;
    const inside = samples.find((s) => inMultiPolygon(s.at, polygons));
    if (inside) return { distM: 0, atM: Math.round(inside.distM) };
  }
  let best = { distM: Infinity, atM: 0 };
  for (const v of vertices(f.geometry)) {
    const r = nearestOnLines(v, lines);
    if (r.distM < best.distM) best = r;
  }
  // A long straight river or shoreline can pass the route far from any of its vertices: measure from the route to it too.
  const edges = f.geometry.type === "lines" ? f.geometry.lines : f.geometry.type === "area" ? f.geometry.polygons.flat() : undefined;
  if (edges) {
    for (const s of samples) {
      const d = nearestOnLines(s.at, edges).distM;
      if (d < best.distM) best = { distM: d, atM: Math.round(s.distM) };
    }
  }
  return best;
}

/** A route sample: where it is, its distance from the start, and how many metres of route it stands for. */
type Sample = { at: Position; distM: number; weightM: number };

/** Samples every 100 m along the whole route, with distance from the start across lines. */
function routeSamples(lines: Position[][]): Sample[] {
  let offset = 0;
  return lines.flatMap((l) => {
    const s = sampleLine(l, SAMPLE_STEP_M);
    const out = s.map((x, i) => ({
      at: x.at,
      distM: offset + x.distM,
      weightM: ((s[i + 1]?.distM ?? x.distM) - (s[i - 1]?.distM ?? x.distM)) / 2,
    }));
    offset = out.at(-1)?.distM ?? offset;
    return out;
  });
}

/** Feature and kid-friendly tags from mapped features near the route; one per tag, with the nearest evidence. */
export function nearbyTags(lines: Position[][], start: Position, features: MappedFeature[]): TrailTag[] {
  const samples = routeSamples(lines);
  const best = new Map<TagKind, Evidence>();
  const offer = (tag: TagKind, e: Evidence) => {
    const old = best.get(tag);
    if (!old || (old.kind === "nearby" && e.kind === "nearby" && e.distM < old.distM)) best.set(tag, e);
  };
  const forests: MappedFeature[] = [];
  for (const f of features) {
    if (f.tags.leisure === "playground") {
      const distM = Math.round(Math.min(...vertices(f.geometry).map((v) => distanceM(v, start))));
      if (distM <= PLAYGROUND_FROM_START_M) offer("kid-friendly", { kind: "nearby", feature: "leisure=playground", distM, atM: 0, osm: f.osm });
      continue;
    }
    const tag = featureTag(f.tags);
    if (!tag) continue;
    if (tag === "forest") { if (f.geometry.type === "area") forests.push(f); continue; }
    const r = nearest(f, lines, samples);
    if (r.distM <= TAG_RADIUS_M) offer(tag, { kind: "nearby", feature: featureLabel(f.tags), ...r, osm: f.osm });
  }
  const totalM = samples.reduce((t, s) => t + s.weightM, 0);
  if (forests.length && totalM > 0) {
    const inside = samples.filter((s) => forests.some((f) => f.geometry.type === "area" && inMultiPolygon(s.at, f.geometry.polygons)));
    const share = inside.reduce((t, s) => t + s.weightM, 0) / totalM; // by distance, so short bits of line don't count extra
    const label = featureLabel(forests[0]?.tags ?? {});
    if (share >= FOREST_MIN_SHARE) offer("forest", { kind: "inside", feature: label, share: Math.round(share * 100) / 100 });
  }
  return [...best].map(([tag, evidence]) => ({ tag, evidence }));
}

/** One entry per tag. Route-tag evidence wins; anything else in `routeTags` is dropped, so re-running gives the same result. */
export function mergeTags(routeTags: TrailTag[], nearby: TrailTag[]): TrailTag[] {
  const own = routeTags.filter((t) => t.evidence.kind === "route-tag");
  const have = new Set(own.map((t) => t.tag));
  return [...own, ...nearby.filter((t) => !have.has(t.tag))];
}

const osmRef = z.string().regex(/^[nwr]\d+$/);
const metres = z.number().int().nonnegative();
export const poiSchema = z.object({ kind: poiKindSchema, at: position, atM: metres, name: z.string().min(1).optional(), osm: osmRef });
export type Poi = z.infer<typeof poiSchema>;

const round6 = (v: number) => Math.round(v * 1e6) / 1e6;
const named = (t: Tags) => (t.name?.trim() ? { name: t.name.trim() } : {});

/** Water, toilets, parking, shelters and viewpoints within 200 m, in order along the route, one of a kind per 50 m. */
export function poisFor(lines: Position[][], features: MappedFeature[]): Poi[] {
  const out: Poi[] = [];
  for (const f of features) {
    const kind = poiKind(f.tags);
    if (!kind) continue;
    const at = middle(f.geometry);
    const r = nearestOnLines(at, lines);
    if (r.distM <= POI_RADIUS_M) out.push({ kind, at: [round6(at[0]), round6(at[1])], atM: r.atM, ...named(f.tags), osm: f.osm });
  }
  const kept: Poi[] = [];
  for (const p of out.sort((a, b) => a.atM - b.atM)) {
    if (!kept.some((k) => k.kind === p.kind && distanceM(k.at, p.at) < POI_MERGE_M)) kept.push(p);
  }
  return kept;
}

export const sightSchema = z.object({
  kind: sightKindSchema,
  name: z.string().min(1),
  at: position,
  distM: metres,
  atM: metres,
  osm: osmRef,
  wikidata: z.string().regex(/^Q\d+$/).optional(),
  /** Short English description from Wikidata (CC0). */
  description: z.string().min(1).optional(),
});
export type Sight = z.infer<typeof sightSchema>;

/** Named sights near the route, as candidates for pickSights. Keeps the Wikidata id for descriptions. */
export function sightsFor(lines: Position[][], features: MappedFeature[]): Sight[] {
  const out: Sight[] = [];
  for (const f of features) {
    const kind = sightKind(f.tags);
    if (!kind) continue;
    const at = middle(f.geometry);
    const r = nearestOnLines(at, lines);
    const qid = f.tags.wikidata;
    const wikidata = qid && /^Q\d+$/.test(qid) ? { wikidata: qid } : {};
    out.push({ kind, name: (f.tags.name as string).trim(), at: [round6(at[0]), round6(at[1])], ...r, osm: f.osm, ...wikidata });
  }
  return pickSights(out);
}

const FIRST: readonly SightKind[] = ["peak", "waterfall"];
/** Within 300 m, peaks and waterfalls first, then nearest; at most 6, one per name and kind (the nearest). */
export function pickSights(candidates: Sight[]): Sight[] {
  const byName = new Map<string, Sight>();
  for (const s of candidates) {
    if (s.distM > SIGHT_RADIUS_M) continue;
    const key = `${s.kind}|${s.name}`;
    const old = byName.get(key);
    if (!old || s.distM < old.distM) byName.set(key, s);
  }
  const rank = (s: Sight) => (FIRST.includes(s.kind) ? 0 : 1);
  return [...byName.values()].sort((a, b) => rank(a) - rank(b) || a.distM - b.distM).slice(0, MAX_SIGHTS);
}
