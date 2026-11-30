/**
 * Plain-language text for a trail page, written from its map data: description, route in words and
 * the evidence behind each tag. Server-only: not exported from index.ts, because it pulls in the trail catalogue.
 */
import { DEFAULT_LOCALE } from "./config";
import { formatClimb, formatDistance } from "./format";
import { distanceM, type Position } from "./geo";
import enAUTrail from "./messages/en-AU.trail.json";
import type { Place } from "./places";
import { steepness, steepRuns, windowGrades } from "./steepness";
import type { TagKind, TrailTag } from "./suitability";
import { surfaceBreakdown } from "./surface";
import type { Trail } from "./trail";
import { type TrailMessageKey, tt } from "./trail-i18n";

const TOWN_RADIUS_M = 50_000;
const MAX_SIGHTS_IN_TEXT = 3;
const STEEP_SENTENCE_MIN_PCT = 10;
const MOSTLY_SHARE = 0.5;

const list = new Intl.ListFormat(DEFAULT_LOCALE, { type: "conjunction" });
const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
const km = (m: number) => formatDistance(m);

/** The nearest town, suburb or village (kind "place") within 50 km of `start`. */
export function nearestTown(start: Position, places: readonly Place[]): { name: string; distM: number } | undefined {
  let best: { name: string; distM: number } | undefined;
  for (const p of places) {
    if (p[1] !== "place") continue;
    const d = distanceM(start, [p[2], p[3]]);
    if (d <= TOWN_RADIUS_M && (!best || d < best.distM)) best = { name: p[0], distM: d };
  }
  return best;
}

/** The window grade with the largest absolute value, or undefined without a profile. */
function steepestWindow(profile: number[], lengthM: number) {
  return windowGrades(profile, lengthM).reduce<{ fromM: number; toM: number; gradePct: number } | undefined>(
    (best, w) => (!best || Math.abs(w.gradePct) > Math.abs(best.gradePct) ? w : best),
    undefined,
  );
}

export function describeTrail(trail: Trail, town?: { name: string; distM: number }): string {
  const activity = tt(trail.family === "bike" ? "trail.text.ride" : "trail.text.walk");
  const length = km(trail.lengthM);
  const { stats } = trail;
  const out: string[] = [];
  if (stats) {
    out.push(tt("trail.text.intro", {
      route: tt(stats.routeType === "loop" ? "trail.text.loop" : "trail.text.oneWay"),
      activity,
      length,
      park: trail.park ? tt("trail.text.park", { park: trail.park }) : "",
      climb: Math.round(stats.gainM) > 0 ? tt("trail.text.climb", { climb: formatClimb(stats.gainM) }) : "",
    }));
  } else {
    out.push(tt("trail.text.introPlain", { activity, length }));
  }

  if (trail.surface) {
    const by = surfaceBreakdown(trail.surface);
    for (const kind of ["sealed", "gravel", "dirt"] as const) {
      if (by[kind] / trail.lengthM >= MOSTLY_SHARE) {
        out.push(tt("trail.text.surface", { surface: tt(`trail.text.surface.${kind}`) }));
        break;
      }
    }
  }

  const steepest = stats && steepestWindow(stats.profile, trail.lengthM);
  if (steepest && Math.round(Math.abs(steepest.gradePct)) >= STEEP_SENTENCE_MIN_PCT) {
    out.push(tt("trail.text.steepest", {
      grade: Math.round(Math.abs(steepest.gradePct)),
      at: km((steepest.fromM + steepest.toM) / 2),
    }));
  }

  const sights = [...(trail.sights ?? [])].slice(0, MAX_SIGHTS_IN_TEXT).sort((a, b) => a.atM - b.atM);
  if (sights.length) out.push(tt("trail.text.passes", { list: list.format(sights.map((s) => s.name)) }));

  if (town) out.push(tt("trail.text.town", { name: town.name, distance: km(town.distM) }));
  return out.join(" ");
}

/** The route as a list of lines for people who can't use the map: start, things along it, steep stretches, end. */
export function routeInWords(trail: Trail): string[] {
  const sightIds = new Set((trail.sights ?? []).map((s) => s.osm));
  const things = [
    ...(trail.sights ?? []).map((s) => ({ kind: s.kind, name: s.name as string | undefined, atM: s.atM })),
    ...(trail.pois ?? []).filter((p) => !sightIds.has(p.osm)).map((p) => ({ kind: p.kind, name: p.name, atM: p.atM })),
  ].sort((a, b) => a.atM - b.atM); // stable: a sight comes before a POI at the same distance

  const lines = [tt("trail.words.start", { lat: trail.start[1].toFixed(4), lon: trail.start[0].toFixed(4) })];
  for (const t of things) {
    const kind = tt(`trail.kind.${t.kind}`);
    lines.push(t.name ? tt("trail.words.named", { kind, name: t.name, at: km(t.atM) }) : tt("trail.words.unnamed", { kind, at: km(t.atM) }));
  }

  if (trail.stats) {
    const { profile } = trail.stats;
    const windows = windowGrades(profile, trail.lengthM);
    for (const [band, from, to] of steepRuns(profile, trail.lengthM)) {
      if (band !== "steep" && band !== "very-steep") continue;
      const grade = Math.round(Math.max(...windows.filter((w) => steepness(w.gradePct) === band && w.fromM < to && w.toM > from).map((w) => Math.abs(w.gradePct))));
      lines.push(tt("trail.words.steep", { from: km(from), to: km(to), grade }));
    }
  }

  lines.push(trail.stats?.routeType === "loop" ? tt("trail.words.loopEnd") : tt("trail.words.oneWayEnd", { length: km(trail.lengthM) }));
  return lines;
}

/** Readable, lower-case name for an OSM `key=value` the pipeline stored; the raw value with spaces if unknown. */
function featureWords(feature: string): string {
  const key = `trail.feature.${feature}`;
  if (key in enAUTrail) return tt(key as TrailMessageKey);
  if (feature.startsWith("historic=")) return tt("trail.feature.historic");
  return feature.replace(/_/g, " ");
}

/** Why a tag is shown, in words. */
export function evidenceText(tag: TrailTag, lengthM: number): string {
  const e = tag.evidence;
  switch (e.kind) {
    case "route-tag": return tt(e.part ? "trail.evidence.routeTagPart" : "trail.evidence.routeTag");
    case "nearby": return tt("trail.evidence.nearby", { distance: km(e.distM), at: km(e.atM) });
    case "inside": return tt("trail.evidence.inside", { feature: featureWords(e.feature), length: km(e.share * lengthM) });
  }
}

const UNTAGGED: { key: "dogs" | "kid-friendly" | "wheelchair"; tags: TagKind[] }[] = [
  { key: "dogs", tags: ["dogs-allowed", "dogs-leashed", "dogs-not-allowed"] },
  { key: "kid-friendly", tags: ["kid-friendly"] },
  { key: "wheelchair", tags: ["wheelchair"] },
];

/** Which of dogs, kid-friendly and wheelchair access have no tag, so the page says "we don't know" rather than "no". */
export function untaggedNote(tags: TrailTag[]): string | undefined {
  const names = UNTAGGED.filter((u) => !tags.some((t) => u.tags.includes(t.tag))).map((u) => tt(`trail.untagged.${u.key}`));
  if (!names.length) return undefined;
  return cap(tt(names.length === 1 ? "trail.untagged.noteOne" : "trail.untagged.note", { list: list.format(names) }));
}
