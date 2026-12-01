// Through the client barrel, not "./geo": the web app loads this in a lazy chunk, and Turbopack only reuses the map
// chunk's geo code when it's reached the same way. Importing "./geo" directly re-split first-load chunks (+3 kB).
import { distanceM, nearestOnLines, type Position } from "./client";

/** Camera values for the 3D flyover and the photo tour. Client-safe: uses only geo.ts (via client.ts). */
export const FLYOVER = { pitch: 60, zoom: 14, exaggeration: 1.5, stepM: 25, lookAheadM: 250, sPerKm: 6, minS: 20, maxS: 90, tourPitch: 50, tourZoom: 15 } as const;

/** A camera stop: where it looks from, its heading (degrees clockwise from north, 0 to under 360) and distance along the route. */
export type CameraPoint = { at: Position; bearing: number; distM: number };

const rad = (d: number) => (d * Math.PI) / 180;

/** Initial bearing from a to b, degrees clockwise from north, 0 <= b < 360. */
function bearingDeg(a: Position, b: Position): number {
  const [lon1, lat1] = a;
  const [lon2, lat2] = b;
  const dLon = rad(lon2 - lon1);
  const y = Math.sin(dLon) * Math.cos(rad(lat2));
  const x = Math.cos(rad(lat1)) * Math.sin(rad(lat2)) - Math.sin(rad(lat1)) * Math.cos(rad(lat2)) * Math.cos(dLon);
  return (((Math.atan2(y, x) * 180) / Math.PI) % 360 + 360) % 360;
}

/** The point `s` metres along a line, given the running length at each vertex. */
function pointAt(line: Position[], cum: number[], s: number): Position {
  const last = line.length - 1;
  if (s <= 0) return line[0] as Position;
  if (s >= (cum[last] as number)) return line[last] as Position;
  let i = 1;
  while ((cum[i] as number) < s) i++;
  const a = line[i - 1] as Position;
  const b = line[i] as Position;
  const span = (cum[i] as number) - (cum[i - 1] as number);
  const t = span === 0 ? 0 : (s - (cum[i - 1] as number)) / span;
  return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
}

/**
 * Camera stops every `stepM` along each line in order, always including each line's ends. `distM` runs on across
 * lines without counting gaps. Each bearing looks `lookAheadM` further along the same line (at a line's end, the
 * bearing of its last step), so a bearing never spans a gap.
 */
export function flyoverPath(lines: Position[][]): CameraPoint[] {
  const out: CameraPoint[] = [];
  let offset = 0;
  for (const line of lines) {
    if (line.length < 2) continue;
    const cum = [0];
    for (let i = 1; i < line.length; i++) cum.push((cum[i - 1] as number) + distanceM(line[i - 1] as Position, line[i] as Position));
    const length = cum[cum.length - 1] as number;
    const stops: number[] = length > 0 ? [0] : [];
    // Interior stops every step; one under half a step from the end is dropped. The start always stays.
    for (let s = FLYOVER.stepM; s < length - FLYOVER.stepM / 2; s += FLYOVER.stepM) stops.push(s);
    stops.push(length);
    const points = stops.map((s) => pointAt(line, cum, s));
    let bearing = 0;
    for (let i = 0; i < stops.length; i++) {
      const from = points[i] as Position;
      const to = pointAt(line, cum, (stops[i] as number) + FLYOVER.lookAheadM);
      if (distanceM(from, to) > 0) bearing = bearingDeg(from, to);
      else if (i > 0) bearing = bearingDeg(points[i - 1] as Position, from);
      out.push({ at: from, bearing, distM: offset + (stops[i] as number) });
    }
    offset += length;
  }
  return out;
}

/** Flyover length in seconds: `sPerKm` per kilometre, clamped to `minS`..`maxS`. */
export function flyoverDurationS(lengthM: number): number {
  return Math.min(FLYOVER.maxS, Math.max(FLYOVER.minS, (lengthM / 1000) * FLYOVER.sPerKm));
}

/** The camera at `fraction` (0 to 1, clamped) of the path, linear in `distM`; bearings turn the short way round. */
export function cameraAt(path: CameraPoint[], fraction: number): CameraPoint {
  if (path.length < 2) return path[0] as CameraPoint;
  const first = path[0] as CameraPoint;
  const last = path[path.length - 1] as CameraPoint;
  const f = Math.min(1, Math.max(0, fraction));
  const target = first.distM + f * (last.distM - first.distM);
  if (f <= 0) return first;
  if (f >= 1) return last;
  let i = 1;
  while (i < path.length - 1 && (path[i] as CameraPoint).distM < target) i++;
  const a = path[i - 1] as CameraPoint;
  const b = path[i] as CameraPoint;
  const span = b.distM - a.distM;
  const t = span === 0 ? 0 : (target - a.distM) / span;
  const turn = ((b.bearing - a.bearing + 540) % 360) - 180;
  return {
    at: [a.at[0] + (b.at[0] - a.at[0]) * t, a.at[1] + (b.at[1] - a.at[1]) * t],
    bearing: (((a.bearing + turn * t) % 360) + 360) % 360,
    distM: target,
  };
}

/** Photos in the order the route passes them; ties keep their input order. */
export function tourOrder<T extends { at: Position }>(photos: readonly T[], lines: Position[][]): T[] {
  return photos
    .map((p, i) => ({ p, i, atM: nearestOnLines(p.at, lines).atM }))
    .sort((x, y) => x.atM - y.atM || x.i - y.i)
    .map((x) => x.p);
}
