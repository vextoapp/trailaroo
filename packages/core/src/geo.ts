/** Geometry helpers. Coordinates are [lon, lat] in EPSG:4326; distances in metres. */
export type Position = [lon: number, lat: number];

const EARTH_RADIUS_M = 6_371_008.8;
const rad = (d: number) => (d * Math.PI) / 180;

/** Great-circle distance between two points, in metres. */
export function distanceM(a: Position, b: Position): number {
  const dLat = rad(b[1] - a[1]);
  const dLon = rad(b[0] - a[0]);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a[1])) * Math.cos(rad(b[1])) * Math.sin(dLon / 2) ** 2;
  return 2 * EARTH_RADIUS_M * Math.asin(Math.min(1, Math.sqrt(h)));
}

/** Length of a line, in metres. */
export function lineLengthM(line: Position[]): number {
  let total = 0;
  for (let i = 1; i < line.length; i++) total += distanceM(line[i - 1] as Position, line[i] as Position);
  return total;
}

/** Length of a multi-line, in metres. */
export function multiLineLengthM(lines: Position[][]): number {
  return lines.reduce((sum, l) => sum + lineLengthM(l), 0);
}

/** Bounding box [west, south, east, north] of a multi-line. */
export function bbox(lines: Position[][]): [number, number, number, number] {
  let w = Infinity, s = Infinity, e = -Infinity, n = -Infinity;
  for (const line of lines) for (const [x, y] of line) {
    if (x < w) w = x;
    if (x > e) e = x;
    if (y < s) s = y;
    if (y > n) n = y;
  }
  return [w, s, e, n];
}

/**
 * Douglas–Peucker simplification with a tolerance in metres, for display only.
 * Uses a local equirectangular projection, which is accurate enough at trail scale.
 */
export function simplify(line: Position[], toleranceM: number): Position[] {
  if (line.length <= 2) return line;
  const lat0 = rad(line[0]?.[1] ?? 0);
  const xy = line.map(([lon, lat]) => [rad(lon) * Math.cos(lat0) * EARTH_RADIUS_M, rad(lat) * EARTH_RADIUS_M] as const);
  const keep = new Uint8Array(line.length);
  keep[0] = keep[line.length - 1] = 1;
  const stack: [number, number][] = [[0, line.length - 1]];
  while (stack.length) {
    const [i, j] = stack.pop() as [number, number];
    const [ax, ay] = xy[i] as readonly [number, number];
    const [bx, by] = xy[j] as readonly [number, number];
    const dx = bx - ax, dy = by - ay;
    const len2 = dx * dx + dy * dy;
    let maxD = 0, maxK = -1;
    for (let k = i + 1; k < j; k++) {
      const [px, py] = xy[k] as readonly [number, number];
      const t = len2 === 0 ? 0 : Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / len2));
      const d = Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
      if (d > maxD) { maxD = d; maxK = k; }
    }
    if (maxD > toleranceM && maxK > 0) {
      keep[maxK] = 1;
      stack.push([i, maxK], [maxK, j]);
    }
  }
  return line.filter((_, k) => keep[k]);
}

/**
 * Join way segments into as few continuous lines as possible, flipping segments
 * where needed. OSM route relations list ways in any direction and sometimes out of order.
 */
export function stitch(segments: Position[][]): Position[][] {
  const same = (a: Position | undefined, b: Position | undefined) => !!a && !!b && a[0] === b[0] && a[1] === b[1];
  const rest = segments.filter((s) => s.length >= 2).map((s) => [...s]);
  const out: Position[][] = [];
  while (rest.length) {
    let line = rest.shift() as Position[];
    let grew = true;
    while (grew) {
      grew = false;
      for (let i = 0; i < rest.length; i++) {
        const s = rest[i] as Position[];
        const head = line[0], tail = line[line.length - 1];
        if (same(tail, s[0])) line = [...line, ...s.slice(1)];
        else if (same(tail, s[s.length - 1])) line = [...line, ...s.slice(0, -1).reverse()];
        else if (same(head, s[s.length - 1])) line = [...s.slice(0, -1), ...line];
        else if (same(head, s[0])) line = [...s.slice(1).reverse(), ...line];
        else continue;
        rest.splice(i, 1);
        grew = true;
        break;
      }
    }
    out.push(line);
  }
  return out;
}

/**
 * Put the pieces stitch() leaves (where OSM has gaps) into walking order, flipping any stored
 * backwards, so the elevation profile and the map scrub follow the route. Starts at the loosest
 * end (furthest from any other piece), then always steps to the nearest unused piece end. The
 * longest piece keeps its mapped direction, so the route isn't turned around (a summit walk stays uphill).
 */
export function orderPieces(lines: Position[][]): Position[][] {
  if (lines.length < 2) return lines;
  const ends = (l: Position[]) => [l[0] as Position, l[l.length - 1] as Position];
  const gap = (p: Position, i: number) => Math.min(...lines.filter((_, j) => j !== i).flatMap((l) => ends(l).map((q) => distanceM(p, q))));
  let start = 0, flipStart = false, loosest = -1;
  for (const [i, l] of lines.entries()) for (const [k, p] of ends(l).entries()) {
    const g = gap(p, i);
    if (g > loosest) { loosest = g; start = i; flipStart = k === 1; }
  }
  const rest = lines.filter((_, i) => i !== start);
  const first = lines[start] as Position[];
  const out = [flipStart ? [...first].reverse() : first];
  while (rest.length) {
    const tail = out[out.length - 1]?.at(-1) as Position;
    let best = 0, flip = false, nearest = Infinity;
    for (const [i, l] of rest.entries()) for (const [k, p] of ends(l).entries()) {
      const d = distanceM(tail, p);
      if (d < nearest) { nearest = d; best = i; flip = k === 1; }
    }
    const next = rest.splice(best, 1)[0] as Position[];
    out.push(flip ? [...next].reverse() : next);
  }
  const longest = lines.reduce((a, b) => (b.length > a.length ? b : a));
  return out.includes(longest) ? out : out.reverse().map((l) => [...l].reverse());
}

/**
 * A stretch between two junctions, or a straight link over a short break (`line` null). `a` and `b` are its ends' keys;
 * `piece` is the one it was cut from.
 */
type Stretch = { a: string; b: string; line: Position[] | null; piece: number };

/** Whether every stretch can be reached from `from`. */
function allReached(stretches: Stretch[], from: string): boolean {
  const seen = new Set([from]);
  let left = stretches;
  for (;;) {
    const next = left.filter((s) => !seen.has(s.a) && !seen.has(s.b));
    if (next.length === left.length) return !left.length;
    for (const s of left) if (seen.has(s.a) || seen.has(s.b)) seen.add(s.a).add(s.b);
    left = next;
  }
}

/**
 * The pieces as one continuous walk that uses every mapped stretch exactly once, or null when there isn't one. Pieces
 * are cut at junctions, so a side trip or a loop's access path is walked where it leaves the trail. A new line starts
 * only after a break of up to `maxLinkM`: a small gap, or the way back from a short dead end. Starts at the end of the
 * walk nearest `start`, but at a dead end rather than a junction: that's the tip of a loop's side path, its way in or
 * just a lookout (the pin is startPin's to choose). When the walk ends where it began, it starts at `start` itself.
 */
export function inOneWalk(lines: Position[][], start: Position, maxLinkM: number): Position[][] | null {
  const key = (p: Position) => `${p[0]},${p[1]}`;
  const at = new Map<string, Position>();
  const degree = new Map<string, number>();
  const pieces = lines.map((l) => l.filter((p, i) => i === 0 || key(p) !== key(l[i - 1] as Position))).filter((l) => l.length > 1);
  for (const l of pieces) for (const [i, p] of l.entries()) {
    at.set(key(p), p);
    degree.set(key(p), (degree.get(key(p)) ?? 0) + (i === 0 || i === l.length - 1 ? 1 : 2));
  }
  const stretches: Stretch[] = [];
  for (const [piece, l] of pieces.entries()) {
    let from = 0;
    for (let i = 1; i < l.length; i++) {
      const k = key(l[i] as Position);
      if (i < l.length - 1 && degree.get(k) === 2 && k !== key(start)) continue;
      stretches.push({ a: key(l[from] as Position), b: k, line: l.slice(from, i + 1), piece });
      from = i;
    }
  }

  // A walk can only begin or end where an odd number of stretches meet, so all but two of those must be linked in pairs.
  const odd = [...degree].filter(([, d]) => d % 2).map(([k]) => k);
  const metres = (a: string, b: string) => distanceM(at.get(a) as Position, at.get(b) as Position);
  let links: Stretch[] | null = null, ends: string[] = [], linkedM = Infinity;
  const pair = (left: string[], unpaired: string[], made: Stretch[], m: number) => {
    if (unpaired.length > 2 || m >= linkedM) return;
    const [a, ...others] = left;
    if (a === undefined) {
      if (allReached([...stretches, ...made], stretches[0]?.a ?? "")) { links = made; ends = unpaired; linkedM = m; }
      return;
    }
    pair(others, [...unpaired, a], made, m);
    for (const b of others) {
      const linkM = metres(a, b);
      if (linkM <= maxLinkM) pair(others.filter((o) => o !== b), unpaired, [...made, { a, b, line: null, piece: -1 }], m + linkM);
    }
  };
  pair(odd, [], [], 0);
  if (!links) return null;

  // Fleury's algorithm: never take a stretch that cuts off part of what's left. Of those it can take, carry on along
  // the same piece if possible, then prefer one in its mapped direction, and take a link only when it has to.
  const nearest = (keys: string[]) => keys.reduce((a, b) => (distanceM(start, at.get(b) as Position) < distanceM(start, at.get(a) as Position) ? b : a));
  const deadEnds = ends.filter((k) => degree.get(k) === 1);
  let here = nearest([deadEnds, ends, stretches.map((s) => s.a)].find((keys) => keys.length) as string[]);
  let left = [...stretches, ...(links as Stretch[])], last: Stretch | undefined;
  const walk: Position[][] = [[]];
  while (left.length) {
    const far = (s: Stretch) => (s.a === here ? s.b : s.a);
    const carriesOn = (s: Stretch) => s.piece === last?.piece && Math.abs(stretches.indexOf(s) - stretches.indexOf(last)) === 1;
    const order = (s: Stretch) => {
      if (!s.line) return 3;
      if (carriesOn(s)) return 0;
      return s.a === here ? 1 : 2;
    };
    const next = left
      .filter((s) => (s.a === here || s.b === here) && allReached(left.filter((o) => o !== s), far(s)))
      .reduce((a, b) => (order(b) < order(a) ? b : a));
    if (next.line) {
      const line = next.a === here ? next.line : [...next.line].reverse();
      const current = walk.at(-1) as Position[];
      current.push(...(current.length ? line.slice(1) : line));
      last = next;
    } else walk.push([]);
    here = far(next);
    left = left.filter((s) => s !== next);
  }
  return walk;
}

/**
 * The unmapped distance in a route split into pieces: the shortest straight links that would join
 * every piece, in metres. Pieces that share a point, or where one ends on the other (a junction), count as joined.
 */
export function gapsM(lines: Position[][]): number {
  const toPiece = (p: Position, line: Position[]) => Math.min(...line.map((q) => distanceM(p, q)));
  const key = ([x, y]: Position) => `${x},${y}`;
  const link = (a: Position[], b: Position[]) => {
    const bPoints = new Set(b.map(key));
    if (a.some((p) => bPoints.has(key(p)))) return 0; // they cross or touch at a shared OSM node
    return Math.min(toPiece(a[0] as Position, b), toPiece(a.at(-1) as Position, b), toPiece(b[0] as Position, a), toPiece(b.at(-1) as Position, a));
  };
  // Prim's minimum spanning tree over the pieces.
  const joined = lines.slice(0, 1);
  const rest = lines.slice(1);
  let total = 0;
  while (rest.length) {
    let best = Infinity, pick = 0;
    for (const [k, b] of rest.entries()) for (const a of joined) {
      const d = link(a, b);
      if (d < best) { best = d; pick = k; }
    }
    joined.push(...rest.splice(pick, 1));
    total += best;
  }
  return total;
}

/** Ray-casting test: is the point inside a polygon ring? */
function inRing([x, y]: Position, ring: Position[]): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i] as Position;
    const [xj, yj] = ring[j] as Position;
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

/** Is the point inside a GeoJSON MultiPolygon (outer rings minus their holes)? */
export function inMultiPolygon(point: Position, polygons: Position[][][]): boolean {
  return polygons.some(([outer, ...holes]) => !!outer && inRing(point, outer) && !holes.some((h) => inRing(point, h)));
}

/** The point `fraction` (0–1) of the way along a multi-line, measured by distance. */
export function pointAlong(lines: Position[][], fraction: number): Position | undefined {
  const total = multiLineLengthM(lines);
  let left = Math.min(1, Math.max(0, fraction)) * total;
  for (const line of lines) {
    for (let i = 1; i < line.length; i++) {
      const a = line[i - 1] as Position, b = line[i] as Position;
      const seg = distanceM(a, b);
      if (left <= seg) {
        const f = seg ? left / seg : 0;
        return [a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f];
      }
      left -= seg;
    }
  }
  return lines.at(-1)?.at(-1);
}

/** The nearest point to `p` on one segment of a multi-line: segment `i - 1` to `i` of line `l`, `t` (0–1) along it. */
export type Projection = { distM: number; atM: number; l: number; i: number; t: number };

/**
 * Call `visit` with the nearest point on each segment of a multi-line, in order, and return the total length.
 * Flat projection around the point, which is accurate to well under a metre at the few hundred metres this is used for.
 */
export function projectOnSegments(p: Position, lines: Position[][], visit: (n: Projection) => void, window?: { fromM: number; toM: number }): number {
  const ky = (Math.PI / 180) * EARTH_RADIUS_M;
  const kx = ky * Math.cos(rad(p[1]));
  let along = 0;
  for (const [l, line] of lines.entries()) {
    for (let i = 1; i < line.length; i++) {
      const a = line[i - 1] as Position, b = line[i] as Position;
      const ax = (a[0] - p[0]) * kx, ay = (a[1] - p[1]) * ky;
      const dx = (b[0] - a[0]) * kx, dy = (b[1] - a[1]) * ky;
      const len2 = dx * dx + dy * dy;
      const seg = Math.sqrt(len2);
      if (!window || (along <= window.toM && along + seg >= window.fromM)) {
        // The part of the segment inside the window, as fractions of it.
        const lo = window && seg ? Math.max(0, (window.fromM - along) / seg) : 0;
        const hi = window && seg ? Math.min(1, (window.toM - along) / seg) : 1;
        const t = len2 ? Math.max(lo, Math.min(hi, -(ax * dx + ay * dy) / len2)) : 0;
        visit({ distM: Math.hypot(ax + t * dx, ay + t * dy), atM: along + t * seg, l, i, t });
      }
      along += seg;
    }
  }
  return along;
}

/** The nearest point of a multi-line to `p`, unrounded; with `window`, of the part from `fromM` to `toM` along it. */
export function nearestProjection(p: Position, lines: Position[][], window?: { fromM: number; toM: number }): Projection | undefined {
  let best: Projection | undefined;
  projectOnSegments(p, lines, (n) => {
    if (n.distM < (best?.distM ?? Infinity)) best = n;
  }, window);
  return best;
}

/**
 * Distance from a point to the nearest point on a multi-line, and how far along the route (across
 * the lines in order) that nearest point is. Whole metres. With `window`, only the part of the route
 * from `fromM` to `toM` along it is searched (`distM` is Infinity when the window misses the route).
 */
export function nearestOnLines(p: Position, lines: Position[][], window?: { fromM: number; toM: number }): { distM: number; atM: number } {
  const best = nearestProjection(p, lines, window);
  return { distM: Math.round(best?.distM ?? Infinity), atM: Math.round(best?.atM ?? 0) };
}

/** The part of a line between `fromM` and `toM` along it, with the cut points interpolated. */
function subLine(line: Position[], fromM: number, toM: number): Position[] {
  const out: Position[] = [];
  let at = 0;
  for (let i = 1; i < line.length; i++) {
    const a = line[i - 1] as Position, b = line[i] as Position;
    const seg = distanceM(a, b);
    const at0 = at, at1 = at + seg;
    at = at1;
    if (seg === 0 || at1 <= fromM || at0 >= toM) continue;
    const at2 = (m: number): Position => {
      const f = (m - at0) / seg;
      return [a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f];
    };
    if (out.length === 0) out.push(at0 >= fromM ? a : at2(fromM));
    out.push(at1 <= toM ? b : at2(toM));
  }
  return out;
}

/**
 * Put runs measured in metres on the full route (`totalM`) onto the display lines, which are
 * simplified and so a little shorter or longer: positions map by fraction of length. A run that
 * crosses from one line to the next comes out as one piece per line.
 */
export function runsOnLines<K extends string>(lines: Position[][], runs: [K, number, number][], totalM: number): { kind: K; line: Position[] }[] {
  const displayM = multiLineLengthM(lines);
  if (!(totalM > 0) || !(displayM > 0)) return [];
  const scale = displayM / totalM;
  const out: { kind: K; line: Position[] }[] = [];
  let start = 0;
  for (const line of lines) {
    const end = start + lineLengthM(line);
    for (const [kind, from, to] of runs) {
      const a = Math.max(from * scale, start), b = Math.min(to * scale, end);
      if (b <= a) continue;
      const piece = subLine(line, a - start, b - start);
      if (piece.length >= 2) out.push({ kind, line: piece });
    }
    start = end;
  }
  return out;
}

/** The 0.1° weather cell a point is in, as "<floor(lat × 10)>_<floor(lon × 10)>", e.g. "-353_1491". Here, not in weather.ts, so client code can use it. */
export const cellOf = ([lon, lat]: Position): string => `${Math.floor(lat * 10)}_${Math.floor(lon * 10)}`;
