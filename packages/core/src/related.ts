// Server-only: scans every trail, so it is not in index.ts (that barrel ships to the browser).
import { distanceM } from "./geo";
import type { Trail } from "./trail";

const NEARBY_M = 10_000;
const SIMILAR_M = 100_000;
const MAX_RELATED = 4;

/** Trails starting within 10 km of this one's start, closest first, up to 4. */
export function nearbyTrails<T extends Trail>(trail: T, all: readonly T[]): T[] {
  return all
    .filter((other) => other.id !== trail.id)
    .map((other) => ({ other, d: distanceM(trail.start, other.start) }))
    .filter(({ d }) => d <= NEARBY_M)
    .sort((a, b) => a.d - b.d)
    .slice(0, MAX_RELATED)
    .map(({ other }) => other);
}

/** Same family, start within 100 km, length within 30%, climb within 30% or 100 m (the wider), not in `exclude`.
 *  Ranked by |ln(lenA/lenB)| + |gainA - gainB| / max(gainA, 100), up to 4. Trails without stats are never similar. */
export function similarTrails<T extends Trail>(trail: T, all: readonly T[], exclude: readonly T[]): T[] {
  if (!trail.stats) return [];
  const gainA = trail.stats.gainM;
  const skip = new Set([trail.id, ...exclude.map((t) => t.id)]);
  const scored: { other: T; score: number }[] = [];
  for (const other of all) {
    if (skip.has(other.id) || !other.stats || other.family !== trail.family) continue;
    const ratio = other.lengthM / trail.lengthM;
    if (ratio < 0.7 || ratio > 1.3) continue;
    const gainDiff = Math.abs(gainA - other.stats.gainM);
    if (gainDiff > Math.max(0.3 * gainA, 100)) continue;
    if (distanceM(trail.start, other.start) > SIMILAR_M) continue;
    scored.push({ other, score: Math.abs(Math.log(trail.lengthM / other.lengthM)) + gainDiff / Math.max(gainA, 100) });
  }
  return scored
    .sort((a, b) => a.score - b.score)
    .slice(0, MAX_RELATED)
    .map(({ other }) => other);
}
