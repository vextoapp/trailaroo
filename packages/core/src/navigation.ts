import { distanceM, lineLengthM, nearestOnLines, nearestProjection, type Position, type Projection, projectOnSegments } from "./geo";
import { countsForDistance, type Gap } from "./recording";

/** The trail a recording follows: what navigation needs, carried on the recording so it works offline. */
export type FollowTrail = { slug: string; name: string; lines: Position[][]; lengthM: number; routeType: "loop" | "one-way"; start: Position };

/** A trail as the API serves it, cut down to what following it needs. */
export function followTrailOf(t: Omit<FollowTrail, "routeType"> & { stats?: { routeType: FollowTrail["routeType"] } }): FollowTrail {
  return { slug: t.slug, name: t.name, lines: t.lines, lengthM: t.lengthM, routeType: t.stats?.routeType ?? "one-way", start: t.start };
}

/** How far from the last position along the trail the next one may be. */
export const WINDOW = { behindM: 300, aheadM: 500 };
export const OFF_ROUTE = { triggerM: 25, clearM: 15, maxAccuracyM: 20, streak: 2 };

/** Two parts of the trail whose distances from a fix differ by less than this are equally good matches: it's GPS noise. */
const SAME_DISTANCE_M = 10;
/**
 * How much nearer (along the trail) a match behind the last position must be to win over one ahead. At the turnaround
 * of an out-and-back trail both legs match, one just behind and one just ahead, and this picks the way back, even when
 * GPS noise makes the furthest fix up to about 20 m short of the turnaround. The cost: it can switch legs that much
 * too early on the way out, which corrects itself by the turnaround. Someone who turns back more than about 20 m early
 * while the legs overlap looks the same as someone retracing the way out, so their distance done counts back down.
 */
const PREFER_AHEAD_M = 40;
const REPAIR_WITHIN_M = 50;
/**
 * The widest break in the mapped trail that a repair crosses. A break is filled with a straight link nobody mapped, so
 * it gets the same slack as the gap's two ends together (50 m each): enough for a road or car park, but not for pieces
 * that are stored in an odd order or kilometres apart.
 */
export const MAX_BREAK_M = 2 * REPAIR_WITHIN_M;
/** The breaks between one piece and the next as stored: the two ends and how far apart they are. (A loop's end and start aren't pieces to join.) */
function breaks(drawn: Position[][]): { ends: [Position, Position]; m: number }[] {
  return drawn.slice(1).map((l, i) => {
    const ends: [Position, Position] = [drawn[i]?.at(-1) as Position, l[0] as Position];
    return { ends, m: distanceM(...ends) };
  });
}
const drawnLines = (trail: Pick<FollowTrail, "lines">) => trail.lines.filter((l) => l.length > 1);
/**
 * Whether the trail's map is in separate pieces: more than MAX_BREAK_M between the end of one and the start of the next.
 * Mostly a side branch leaves from partway along another piece; sometimes part of the trail isn't mapped. Either way the
 * distance along the lines isn't the distance along the trail, so there's no telling how far is left.
 */
export const inSeparatePieces = (trail: Pick<FollowTrail, "lines">): boolean => breaks(drawnLines(trail)).some((b) => b.m > MAX_BREAK_M);

/** Crossing a break wider than this means being more than 25 m from both pieces, so off the trail as far as the alert knows. */
const HOLD_BREAK_M = 2 * OFF_ROUTE.triggerM;
/** They took the break if the last place they were on the trail is this close to one of its ends. */
const AT_END_M = 50;
/** How much further than straight across the break the way over it may take them. */
const BREAK_SLACK_M = 100;
/** The longest break to hold the alert for: over a longer one a real wrong turn would be told far too late. */
const MAX_HOLD_M = 500;

/** Two pieces this close partway along are joined there: twice what simplifying the lines can move them, and rounding. */
const MEET_M = 10;

/** The two ends of piece `l` are numbers 2l and 2l + 1. */
const pieceOf = (end: number) => end >> 1;

/** Whether two lines cross. Flat, which is accurate enough over one trail. */
function cross(a: Position[], b: Position[]): boolean {
  const side = (p: Position, q: Position, r: Position) => Math.sign((q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0]));
  return a.slice(1).some((q, i) => b.slice(1).some((s, j) => {
    const p = a[i] as Position, r = b[j] as Position;
    return side(p, q, r) !== side(p, q, s) && side(r, s, p) !== side(r, s, q);
  }));
}
/** Whether two pieces meet anywhere along them. Simplifying can drop the point they share, so near enough counts too. */
const meet = (a: Position[], b: Position[]): boolean =>
  cross(a, b) || a.some((p) => nearestOnLines(p, [b]).distM <= MEET_M) || b.some((p) => nearestOnLines(p, [a]).distM <= MEET_M);

/**
 * The gaps in the mapped trail: where a piece, or a group of pieces, is more than HOLD_BREAK_M from all the rest. Each
 * has the end nearest the other side on both sides, and how far across it is from there. `group` says which pieces are
 * joined, directly or through others. `toPiece[e][l]` is how far end `e` is from piece `l`.
 */
function gapsBetween(drawn: Position[][], toPiece: number[][]): { gaps: { end: number; m: number }[]; group: number[] } {
  let now = drawn.map((_, l) => l);
  // Pieces that meet partway along are joined, however far off their ends are.
  for (const [i, a] of drawn.entries()) for (const [j, b] of drawn.slice(0, i).entries()) {
    const from = now[i], to = now[j] as number;
    if (from !== to && meet(a, b)) now = now.map((g) => (g === from ? to : g));
  }
  let group = now;
  const gaps: { end: number; m: number }[] = [];
  /** The end in group `a` nearest to group `b`. */
  const nearest = (a: number, b: number) =>
    toPiece.map((row, end) => ({ end, m: now[pieceOf(end)] === a ? Math.min(...row.filter((_, l) => now[l] === b)) : Infinity })).reduce((x, y) => (y.m < x.m ? y : x));
  // Join the two groups nearest each other until there's one left.
  for (;;) {
    const ids = [...new Set(now)];
    const pairs = ids.flatMap((a) => ids.filter((b) => b > a).map((b) => {
      const sides = [nearest(a, b), nearest(b, a)];
      return { a, b, sides, m: Math.min(...sides.map((s) => s.m)) };
    }));
    if (!pairs.length) return { gaps, group };
    const { a, b, sides, m } = pairs.reduce((x, y) => (y.m < x.m ? y : x));
    now = now.map((g) => (g === b ? a : g));
    // A gap can open partway along a piece, whose nearest end may then be nowhere near it.
    if (m > HOLD_BREAK_M) gaps.push(...sides.filter((s) => s.m <= m + BREAK_SLACK_M));
    else group = now;
  }
}

/** Each trail's ends to hold the alert at, and how far from them. Kept, as working them out measures every piece and this is asked on every fix. */
const holds = new WeakMap<FollowTrail, { end: Position; withinM: number }[]>();
function holdsOf(trail: FollowTrail) {
  const made = holds.get(trail);
  if (made) return made;
  const drawn = drawnLines(trail);
  const ends = drawn.flatMap((l) => [l[0] as Position, l.at(-1) as Position]);
  const toPiece = ends.map((end) => drawn.map((l) => nearestOnLines(end, [l]).distM));
  // Where another piece passes the end the trail carries on there.
  const loose = (end: number) => toPiece[end]?.every((m, l) => l === pieceOf(end) || m > OFF_ROUTE.triggerM) ?? false;
  const { gaps, group } = gapsBetween(drawn, toPiece);
  // Most breaks between one piece and the next as stored are only where a side branch starts or finishes. The way over
  // may not be mapped when the pieces are in different groups, or when it's short and neither end joins another piece.
  const stored = breaks(drawn).flatMap(({ m }, i) => {
    const sides = [2 * i + 1, 2 * i + 2];
    const missing = m > HOLD_BREAK_M && (group[i] !== group[i + 1] || (m <= MAX_BREAK_M && sides.every(loose)));
    return missing ? sides.map((end) => ({ end, m })) : [];
  });
  const out = [...gaps, ...stored].filter(({ end }) => loose(end)).map(({ end, m }) => ({ end: ends[end] as Position, withinM: Math.min(m, MAX_HOLD_M) + BREAK_SLACK_M }));
  holds.set(trail, out);
  return out;
}
/**
 * Whether someone last on the trail at `last` may be walking a part of it that isn't mapped: they left at an end that
 * borders a gap, and are no further from that end than the gap is wide (up to a limit), give or take.
 */
export const inBreak = (last: Position, p: Position, trail: FollowTrail): boolean =>
  holdsOf(trail).some(({ end, withinM }) => distanceM(last, end) <= AT_END_M && distanceM(p, end) <= withinM);

/**
 * Where the trail comes this close to itself, a repair can step from one part to the other. When routes are compared
 * a step counts this much extra, so a route between overlapping legs stays on one unless changing really is shorter.
 */
const STEP_ACROSS_M = 10;
/** Points closer than this along the trail are the same stretch of it, so a repair follows its bends instead of cutting them. */
const SAME_STRETCH_M = 50;
/** Spacing of the network's points: close enough that the step across at a crossing is only a few metres. */
const NODE_EVERY_M = 5;
/** A loop's two ends can be this far apart, as in routeType(): many start and finish at different corners of a car park. */
const LOOP_ENDS_M = 300;
const PACE_AFTER_M = 200;

/**
 * Every place where the trail passes closest to `p`: one per leg, however many vertices each leg has. `distM` is to
 * the nearest of them (Infinity with no line) and `totalM` is the length of the lines, on the same scale as `atM`.
 */
function passes(p: Position, lines: Position[][]): { all: Projection[]; distM: number; totalM: number } {
  const all: Projection[] = [];
  let distM = Infinity;
  // A segment's nearest point at its end vertex only counts if the next segment is also nearest at that vertex.
  let atEnd: Projection | undefined, prev: Projection | undefined;
  const totalM = projectOnSegments(p, lines, (n) => {
    distM = Math.min(distM, n.distM);
    const a = lines[n.l]?.[n.i - 1], b = lines[n.l]?.[n.i];
    if (a && b && a[0] === b[0] && a[1] === b[1]) return; // a repeated point is not a segment
    const joined = prev?.l === n.l;
    if (atEnd && (!joined || n.t === 0)) all.push(atEnd);
    if (n.t > 0 && n.t < 1) all.push(n);
    if (n.t === 0 && !joined) all.push(n);
    atEnd = n.t === 1 ? n : undefined;
    prev = n;
  });
  if (atEnd) all.push(atEnd);
  return { all, distM, totalM };
}

/** Of the passes as near as `nearestM` (give or take GPS noise), the one that best continues from `lastM`. */
function continuing(all: Projection[], nearestM: number, lastM: number): Projection | undefined {
  const cost = (n: Projection) => (n.atM >= lastM ? n.atM - lastM : lastM - n.atM + PREFER_AHEAD_M);
  return all.filter((n) => n.distM <= nearestM + SAME_DISTANCE_M).reduce<Projection | undefined>((a, b) => (a && cost(a) <= cost(b) ? a : b), undefined);
}

/**
 * Where a fix is along the trail. Pass the last `atM` back in as `lastAtM` (null for the first fix), so a trail that
 * doubles back or crosses itself doesn't jump to the wrong leg.
 * `atM` (in and out), `doneM` and `toGoM` are on the scale of `trail.lengthM`; the display lines are simplified, so
 * their own length differs a little. `offM` is a real distance, to the nearest point of the whole trail.
 */
export function progress(p: Position, trail: FollowTrail, lastAtM: number | null): { atM: number; offM: number; doneM: number; toGoM: number } {
  const { all, distM, totalM } = passes(p, trail.lines);
  if (!(totalM > 0)) return { atM: 0, offM: distanceM(p, trail.start), doneM: 0, toGoM: trail.lengthM };
  const scale = trail.lengthM / totalM;
  const atM = Math.min(1, Math.max(0, locate(p, trail.lines, all, distM, lastAtM === null || !(scale > 0) ? null : lastAtM / scale) / totalM)) * trail.lengthM;
  return { atM, offM: distM, doneM: atM, toGoM: trail.lengthM - atM };
}

/** Everywhere the trail passes its start pin, in metres along it: a loop can cross itself there. */
export function startsAtM(trail: FollowTrail): number[] {
  const { all, distM, totalM } = passes(trail.start, trail.lines);
  if (!(totalM > 0)) return [0];
  return all.filter((n) => n.distM <= distM + SAME_DISTANCE_M).map((n) => (n.atM / totalM) * trail.lengthM);
}

/** The position along the lines, in the lines' own metres. */
function locate(p: Position, lines: Position[][], all: Projection[], distM: number, lastM: number | null): number {
  if (lastM === null) {
    // At a trailhead that is both start and finish, people are starting.
    const first = lines.find((l) => l.length > 1)?.[0];
    const atStart = first && distanceM(p, first) <= OFF_ROUTE.triggerM;
    return atStart ? nearestOnLines(p, lines, { fromM: 0, toM: 2 * OFF_ROUTE.triggerM }).atM : (continuing(all, distM, 0)?.atM ?? 0);
  }
  const window = { fromM: lastM - WINDOW.behindM, toM: lastM + WINDOW.aheadM };
  const near = nearestProjection(p, lines, window) ?? { distM: Infinity, atM: lastM };
  // On the trail, but not near the last position: a shortcut or a long gap, so look along the whole trail.
  if (near.distM > OFF_ROUTE.triggerM && distM <= OFF_ROUTE.triggerM) return continuing(all, distM, lastM)?.atM ?? near.atM;
  const inWindow = all.filter((n) => n.atM >= window.fromM && n.atM <= window.toM);
  return continuing(inWindow, near.distM, lastM)?.atM ?? near.atM;
}

export type OffRoute = { off: boolean; streak: number };

/**
 * A fix too poor to tell on the trail from off it. One further off than its accuracy can explain isn't: they've left.
 * But one from phone masts or Wi-Fi (worse than 50 m) never tells, as it can be further out than it says.
 */
export const cantTell = (offM: number, accuracy: number): boolean => !countsForDistance(accuracy) || (accuracy > OFF_ROUTE.maxAccuracyM && offM - accuracy <= OFF_ROUTE.triggerM);

/**
 * The off-route alert: on after two fixes in a row more than 25 m from the trail, off again after one within 15 m.
 * Fixes that can't tell change nothing.
 */
export function offRoute(s: OffRoute, offM: number, accuracy: number): OffRoute {
  if (cantTell(offM, accuracy)) return s;
  if (offM > OFF_ROUTE.triggerM) return { off: s.off || s.streak + 1 >= OFF_ROUTE.streak, streak: s.streak + 1 };
  return { off: s.off && offM > OFF_ROUTE.clearM, streak: 0 };
}

/** Seconds to go at the pace so far; null until 200 m are done, when that pace starts to mean something. */
export function timeToGoS(toGoM: number, movingS: number, doneM: number): number | null {
  return doneM < PACE_AFTER_M || movingS <= 0 ? null : (toGoM * movingS) / doneM;
}

const DAY_MS = 86_400_000;
const rad = (d: number) => (d * Math.PI) / 180;
const deg = (r: number) => (r * 180) / Math.PI;

/** The sun's declination in degrees and the equation of time in minutes (NOAA solar calculator, after Meeus). */
function sun(t: number): { declination: number; eqTimeMin: number } {
  const c = (t / DAY_MS + 2_440_587.5 - 2_451_545) / 36_525; // Julian centuries since 2000
  const meanLon = rad(280.46646 + c * (36_000.76983 + c * 0.0003032));
  const anomaly = rad(357.52911 + c * (35_999.05029 - 0.0001537 * c));
  const eccentricity = 0.016708634 - c * (0.000042037 + 0.0000001267 * c);
  const centre = Math.sin(anomaly) * (1.914602 - c * (0.004817 + 0.000014 * c)) + Math.sin(2 * anomaly) * (0.019993 - 0.000101 * c) + Math.sin(3 * anomaly) * 0.000289;
  const node = rad(125.04 - 1934.136 * c);
  const apparentLon = meanLon + rad(centre - 0.00569 - 0.00478 * Math.sin(node));
  const obliquity = rad(23.439291 - 0.0130042 * c + 0.00256 * Math.cos(node));
  const y = Math.tan(obliquity / 2) ** 2;
  const eq = y * Math.sin(2 * meanLon) - 2 * eccentricity * Math.sin(anomaly) + 4 * eccentricity * y * Math.sin(anomaly) * Math.cos(2 * meanLon)
    - 0.5 * y * y * Math.sin(4 * meanLon) - 1.25 * eccentricity ** 2 * Math.sin(2 * anomaly);
  return { declination: deg(Math.asin(Math.sin(obliquity) * Math.sin(apparentLon))), eqTimeMin: 4 * deg(eq) };
}

/**
 * Sunset on the day `day` falls in at that place (by the sun, so midnight is within an hour or two of the clock's);
 * null when the sun doesn't set, or doesn't rise. For a flat horizon: in a valley the sun goes sooner.
 */
export function sunset(day: Date, at: Position): Date | null {
  const [lon, lat] = at;
  const offsetMs = (lon / 360) * DAY_MS;
  const noon = (Math.floor((day.getTime() + offsetMs) / DAY_MS) + 0.5) * DAY_MS - offsetMs;
  let t = noon;
  // The sun moves a little between noon and sunset, so work it out again at the time found.
  for (let i = 0; i < 3; i++) {
    const { declination, eqTimeMin } = sun(t);
    // 90.833°: the sun's upper edge on the horizon, with refraction.
    const cosHour = Math.cos(rad(90.833)) / (Math.cos(rad(lat)) * Math.cos(rad(declination))) - Math.tan(rad(lat)) * Math.tan(rad(declination));
    if (!(Math.abs(cosHour) <= 1)) return null;
    t = noon + (4 * deg(Math.acos(cosHour)) - eqTimeMin) * 60_000;
  }
  return new Date(t);
}

/** Compass bearing from one point to another, in degrees: 0 is north, clockwise. */
export function bearingDeg(a: Position, b: Position): number {
  const dLon = rad(b[0] - a[0]), latA = rad(a[1]), latB = rad(b[1]);
  const east = Math.sin(dLon) * Math.cos(latB);
  const north = Math.cos(latA) * Math.sin(latB) - Math.sin(latA) * Math.cos(latB) * Math.cos(dLon);
  return (deg(Math.atan2(east, north)) + 360) % 360;
}

function pointOf(n: Pick<Projection, "l" | "i" | "t">, lines: Position[][]): Position {
  const a = lines[n.l]?.[n.i - 1] as Position, b = lines[n.l]?.[n.i] as Position;
  return [a[0] + (b[0] - a[0]) * n.t, a[1] + (b[1] - a[1]) * n.t];
}

/** The nearest point of the trail; its start if the trail has no line. */
export function nearestOnTrail(p: Position, trail: FollowTrail): Position {
  const nearest = nearestProjection(p, trail.lines);
  return nearest ? pointOf(nearest, trail.lines) : trail.start;
}

const partsOf = (segM: number) => Math.max(1, Math.ceil(segM / NODE_EVERY_M));

/** Points of the trail as a network: `at` is metres along the trail, `links` the points one step away and their cost in metres. */
type Node = { p: Position; l: number; at: number; vertex: boolean; links: { to: number; m: number }[] };

/**
 * The trail as a network to walk: along its lines, across to another part of it within 10 m, over the break to the next
 * piece, and from a loop's finish to its start. Wide breaks are in it too, so that repairLine can tell when the
 * shortest route needs one. `firstOf(l, i)` is the first node after the start of segment `i` of line `l`.
 */
function network({ lines, routeType }: FollowTrail): { nodes: Node[]; firstOf: (l: number, i: number) => number } {
  const nodes: Node[] = [];
  const firsts: number[][] = [];
  const link = (a: number, b: number, m: number) => {
    nodes[a]?.links.push({ to: b, m });
    nodes[b]?.links.push({ to: a, m });
  };
  const add = (p: Position, l: number, at: number, vertex: boolean) => nodes.push({ p, l, at, vertex, links: [] }) - 1;
  let at = 0;
  for (const [l, line] of lines.entries()) {
    const start = line[0];
    if (!start) continue;
    const before = nodes.length - 1;
    const first = add(start, l, at, true);
    if (before >= 0) link(before, first, distanceM(nodes[before]?.p as Position, start));
    const mine: number[] = [];
    firsts[l] = mine;
    for (let i = 1; i < line.length; i++) {
      const segM = distanceM(line[i - 1] as Position, line[i] as Position);
      const parts = partsOf(segM);
      mine[i] = nodes.length;
      for (let k = 1; k <= parts; k++) {
        const n = add(pointOf({ l, i, t: k / parts }, lines), l, at + (k / parts) * segM, k === parts);
        link(n - 1, n, segM / parts);
      }
      at += segM;
    }
  }
  const start = nodes[0], finish = nodes.at(-1);
  // Only on a loop: a one-way trail can end near where it starts with nothing walkable in between.
  if (routeType === "loop" && start && finish && start !== finish) {
    const closingM = distanceM(finish.p, start.p);
    if (closingM <= LOOP_ENDS_M) link(nodes.length - 1, 0, closingM);
  }
  linkAcross(nodes, link);
  return { nodes, firstOf: (l, i) => firsts[l]?.[i] as number };
}

/** Link each node to the nearest point of every other part of the trail within 10 m, found through a grid of 10 m cells. */
function linkAcross(nodes: Node[], link: (a: number, b: number, m: number) => void): void {
  const cells = new Map<string, number[]>();
  const latM = distanceM([0, 0], [0, 1]), lonM = latM * Math.cos(rad(nodes[0]?.p[1] ?? 0));
  const cell = (p: Position) => [Math.floor((p[0] * lonM) / STEP_ACROSS_M), Math.floor((p[1] * latM) / STEP_ACROSS_M)] as const;
  for (const [n, node] of nodes.entries()) {
    const [x, y] = cell(node.p);
    // How far to a neighbour of a candidate, or Infinity past the end of its piece.
    const toBeside = (c: number, l: number) => (nodes[c]?.l === l ? distanceM(node.p, nodes[c].p) : Infinity);
    for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) for (const c of cells.get(`${x + dx},${y + dy}`) ?? []) {
      const other = nodes[c] as Node;
      if (other.l === node.l && Math.abs(other.at - node.at) < SAME_STRETCH_M) continue;
      const m = distanceM(node.p, other.p);
      if (m <= STEP_ACROSS_M && m <= toBeside(c - 1, other.l) && m <= toBeside(c + 1, other.l)) link(n, c, m + STEP_ACROSS_M);
    }
    const key = `${x},${y}`;
    const here = cells.get(key);
    if (here) here.push(n);
    else cells.set(key, [n]);
  }
}

/** The shortest route through the network from any of `from` to any of `to`, counting each one's own distance from the hiker. */
function shortestRoute(nodes: Node[], from: Map<number, number>, to: Map<number, number>): number[] | undefined {
  const dist = new Float64Array(nodes.length).fill(Infinity);
  const prev = new Int32Array(nodes.length).fill(-1);
  // Dijkstra with one queue per whole metre, which needs no heap. A queue can grow while it is being read.
  const queues: number[][] = [];
  let end = -1, best = Infinity;
  const reach = (n: number, m: number, via: number) => {
    if (m >= (dist[n] as number)) return;
    dist[n] = m;
    prev[n] = via;
    const lastM = to.get(n);
    if (lastM !== undefined && m + lastM < best) { best = m + lastM; end = n; }
    const queue = queues[Math.floor(m)];
    if (queue) queue.push(n);
    else queues[Math.floor(m)] = [n];
  };
  for (const [n, m] of from) reach(n, m, -1);
  // Nothing further out than the best way so far can improve on it, so a short gap looks at a short stretch of trail.
  for (let metre = 0; metre < queues.length && metre <= best; metre++) for (const n of queues[metre] ?? []) {
    const m = dist[n] as number;
    if (Math.floor(m) === metre) for (const next of nodes[n]?.links ?? []) reach(next.to, m + next.m, n);
  }
  if (end < 0) return undefined;
  const route: number[] = [];
  for (let n = end; n >= 0; n = prev[n] as number) route.push(n);
  return route.reverse();
}

export type Repaired = { line: Position[]; addedM: number };

/**
 * Repairs gaps along a trail. The network is built once, on the first gap that needs it, so keep the result to repair
 * many gaps on the same trail.
 *
 * A repair is the shortest route along the trail between the gap's two ends, turning off wherever the trail meets
 * itself (a junction, a crossing, a loop's start). So it can fall short of what was walked: someone who went the long
 * way round, or did a whole lap, gets only the short way added.
 * Null unless both ends are within 50 m of the trail, and null when the shortest route crosses a break of more than
 * 100 m, even if the trail also goes round it: nobody can say the hiker went that way.
 */
export function repairer(trail: FollowTrail): (gap: Pick<Gap, "fromAt" | "toAt">) => Repaired | null {
  let built: ReturnType<typeof network> | undefined;
  return (gap) => {
    // Where each end may be on the trail: more than one place when several are about as near.
    const [starts = [], finishes = []] = [gap.fromAt, gap.toAt].map((p) => {
      const { all, distM } = passes(p, trail.lines);
      return all.filter((n) => n.distM <= Math.min(distM + SAME_DISTANCE_M, REPAIR_WITHIN_M));
    });
    if (!starts.length || !finishes.length) return null;
    built ??= network(trail);
    const { nodes, firstOf } = built;
    const size = nodes.length;
    // The gap's ends join the network for this repair only: each between the two nodes beside it, and to the other
    // ends in the same step. The nodes beside them only gain links to the ends, which are taken off again after.
    const steps = new Map<number, { n: number; at: number }[]>();
    const place = (n: Projection) => {
      const parts = partsOf(distanceM(trail.lines[n.l]?.[n.i - 1] as Position, trail.lines[n.l]?.[n.i] as Position));
      const part = Math.min(parts - 1, Math.floor(n.t * parts));
      const after = firstOf(n.l, n.i) + part;
      const fromAt = (nodes[after - 1] as Node).at, toAt = (nodes[after] as Node).at;
      const at = fromAt + (n.t * parts - part) * (toAt - fromAt);
      const id = nodes.push({ p: pointOf(n, trail.lines), l: n.l, at, vertex: false, links: [] }) - 1;
      const beside = steps.get(after) ?? [after - 1, after].map((k) => ({ n: k, at: (nodes[k] as Node).at }));
      for (const other of beside) {
        const m = Math.abs(other.at - at);
        nodes[id]?.links.push({ to: other.n, m });
        nodes[other.n]?.links.push({ to: id, m });
      }
      beside.push({ n: id, at });
      steps.set(after, beside);
      return [id, n.distM] as const;
    };
    const from = new Map(starts.map(place)), to = new Map(finishes.map(place));
    const route = shortestRoute(nodes, from, to);
    const points = route?.map((n) => nodes[n] as Node);
    for (const after of steps.keys()) for (const k of [after - 1, after]) {
      const links = (nodes[k] as Node).links;
      while ((links.at(-1)?.to ?? 0) >= size) links.pop();
    }
    nodes.length = size;
    if (!route || !points) return null;
    const stepM = (k: number) => distanceM(points[k - 1]?.p as Position, points[k]?.p as Position);
    // Only a break between pieces, or between a loop's finish and start, can be this long. The way over it isn't mapped.
    if (route.some((_, k) => k > 0 && stepM(k) > MAX_BREAK_M)) return null;
    // Keep the trail's own points and those where the route turns off, not the ones added in between.
    const alongside = (k: number) => {
      const a = route[k - 1] as number, b = route[k] as number;
      return a >= size || b >= size || Math.abs(a - b) === 1;
    };
    const kept = points.filter((node, k) => k === 0 || k === route.length - 1 || node.vertex || !alongside(k) || !alongside(k + 1));
    // An end right at one of the trail's points would otherwise be there twice.
    const line = kept.map((node) => node.p).filter((p, k, all) => k === 0 || distanceM(all[k - 1] as Position, p) > 0);
    // Both ends at the same place still make a line.
    if (line.length === 1) line.push(line[0] as Position);
    return { line, addedM: lineLengthM(line) };
  };
}

/** The line that fills one gap, and its length: straight across, or along the trail (see `repairer`). */
export function repairLine(gap: Pick<Gap, "fromAt" | "toAt">, mode: "trail" | "straight", trail?: FollowTrail): Repaired | null {
  if (mode === "straight") return { line: [gap.fromAt, gap.toAt], addedM: distanceM(gap.fromAt, gap.toAt) };
  return trail ? repairer(trail)(gap) : null;
}

/** A position in degrees, minutes and seconds, to read out to emergency services: 35°16′51″ S 149°07′48″ E. */
export function toDms(lat: number, lon: number): string {
  const part = (d: number, positive: string, negative: string) => {
    const s = Math.round(Math.abs(d) * 3600);
    const two = (n: number) => String(n).padStart(2, "0");
    return `${Math.floor(s / 3600)}°${two(Math.floor(s / 60) % 60)}′${two(s % 60)}″ ${d < 0 ? negative : positive}`;
  };
  return `${part(lat, "N", "S")} ${part(lon, "E", "W")}`;
}
