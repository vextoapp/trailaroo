import { climb } from "./elevation";
import { distanceM, type Position } from "./geo";

export const ACTIVITIES = ["hiking", "walking", "running", "trail-running", "backpacking", "bird-watching", "rock-climbing", "via-ferrata", "mountain-biking", "road-biking", "bike-touring", "horse-riding", "off-road-driving", "scenic-driving", "skiing", "cross-country-skiing", "snowshoeing", "paddle-sports", "fishing", "camping"] as const;
export type Activity = (typeof ACTIVITIES)[number];

export type RecordFamily = "foot" | "technical" | "bike" | "vehicle" | "snow" | "water";
export type Preset = { family: RecordFamily; autoPauseKmh: number | null; glitchMps: number; keepEvery: 1 | 5; offRouteDefault: boolean; mainStat: "pace" | "time" | "speed" };

const FOOT: Preset = { family: "foot", autoPauseKmh: 1, glitchMps: 10, keepEvery: 1, offRouteDefault: true, mainStat: "pace" };
const TECHNICAL: Preset = { family: "technical", autoPauseKmh: null, glitchMps: 10, keepEvery: 1, offRouteDefault: false, mainStat: "time" };
const BIKE: Preset = { family: "bike", autoPauseKmh: 3, glitchMps: 25, keepEvery: 1, offRouteDefault: true, mainStat: "speed" };
const VEHICLE: Preset = { family: "vehicle", autoPauseKmh: null, glitchMps: 60, keepEvery: 5, offRouteDefault: false, mainStat: "speed" };
const SKI: Preset = { family: "snow", autoPauseKmh: null, glitchMps: 40, keepEvery: 1, offRouteDefault: false, mainStat: "speed" };
const SNOWSHOE: Preset = { family: "snow", autoPauseKmh: 1, glitchMps: 40, keepEvery: 1, offRouteDefault: true, mainStat: "pace" };
const WATER: Preset = { family: "water", autoPauseKmh: null, glitchMps: 10, keepEvery: 5, offRouteDefault: false, mainStat: "speed" };

const PRESETS: Record<Activity, Preset> = {
  hiking: FOOT, walking: FOOT, running: FOOT, "trail-running": FOOT, backpacking: FOOT, "bird-watching": FOOT,
  "rock-climbing": TECHNICAL, "via-ferrata": TECHNICAL,
  "mountain-biking": BIKE, "road-biking": BIKE, "bike-touring": BIKE, "horse-riding": BIKE,
  "off-road-driving": VEHICLE, "scenic-driving": VEHICLE,
  skiing: SKI, "cross-country-skiing": SKI, snowshoeing: SNOWSHOE,
  "paddle-sports": WATER, fishing: WATER, camping: WATER,
};

/** The recording preset (auto-pause, glitch speed, sampling, off-route default, main stat) for an activity's family. */
export const presetFor = (activity: Activity): Preset => PRESETS[activity];

/** A raw GPS fix. `t` is epoch ms when it was taken, as far as the phone can say. */
export type Fix = { t: number; lon: number; lat: number; ele: number | null; accuracy: number; speed: number | null; heading: number | null };
/** A stored track point. `seq` is the phone's own sequence number. */
export type Point = { seq: number; t: number; lon: number; lat: number; ele: number | null; accuracy: number; speed: number | null };
/** A time span in epoch ms. */
export type Span = { from: number; to: number };
export type GapRepair = "trail" | "straight" | "none";
export type Gap = { from: number; to: number; fromAt: Position; toAt: Position; repair?: GapRepair; addedM?: number };

const FIRST_FIX_ACCURACY_M = 30;
const FIRST_FIX_WAIT_MS = 20_000;
const BATTERY_SAVER_EVERY = 5;
const AUTO_PAUSE_AFTER_MS = 30_000;

export type FilterState = { firstSeenAt?: number; last?: Fix; started: boolean; sinceKept: number };

/** Accuracy worse than 50 m is kept on the track but not counted for distance. */
export const countsForDistance = (accuracy: number) => accuracy <= 50;

const fixDistanceM = (a: { lon: number; lat: number }, b: { lon: number; lat: number }) => distanceM([a.lon, a.lat], [b.lon, b.lat]);

/**
 * Decide whether to keep a fix. The first fix waits for accuracy within 30 m or 20 s; after that, fixes not newer
 * than the last one and jumps faster than the glitch speed are dropped, and thinning keeps one in 5 where the
 * family (or battery saver) asks for it. `came`: when it was handed over, which the 20 s go by.
 */
export function filterFix(state: FilterState, fix: Fix, preset: Preset, batterySaver: boolean, came = fix.t): { state: FilterState; keep: boolean } {
  const every = batterySaver ? BATTERY_SAVER_EVERY : preset.keepEvery;
  if (!state.started) {
    const firstSeenAt = state.firstSeenAt ?? came;
    if (fix.accuracy > FIRST_FIX_ACCURACY_M && came - firstSeenAt < FIRST_FIX_WAIT_MS) return { state: { ...state, firstSeenAt }, keep: false };
    return { state: { firstSeenAt, last: fix, started: true, sinceKept: every > 1 ? 1 : 0 }, keep: true };
  }
  const last = state.last;
  if (last) {
    if (fix.t <= last.t) return { state, keep: false };
    if (fixDistanceM(last, fix) / ((fix.t - last.t) / 1000) > preset.glitchMps) return { state, keep: false };
  }
  // A thinned-out fix still counts as "last", so stale and glitch checks run against the newest real fix.
  if (state.sinceKept === 0) return { state: { ...state, last: fix, sinceKept: every > 1 ? 1 : 0 }, keep: true };
  return { state: { ...state, last: fix, sinceKept: (state.sinceKept + 1) % every }, keep: false };
}

export type AutoPauseState = { slowSince?: number; paused: boolean };

/** Auto-pause after 30 s below `kmh`; resumes on the next fix at or above it. `kmh` null turns it off. */
export function autoPause(state: AutoPauseState, fix: Fix, prev: Fix | undefined, kmh: number | null): AutoPauseState {
  if (kmh === null) return { paused: false };
  let mps = fix.speed;
  if (mps === null && prev && fix.t > prev.t) mps = fixDistanceM(prev, fix) / ((fix.t - prev.t) / 1000);
  if (mps === null) return state;
  if (mps * 3.6 >= kmh) return { paused: false };
  const slowSince = state.slowSince ?? fix.t;
  return { slowSince, paused: fix.t - slowSince >= AUTO_PAUSE_AFTER_MS };
}

export const GAP_MS = 60_000;
export const isGap = (prevT: number, t: number) => t - prevT > GAP_MS;

export type TrackStats = { distanceM: number; estimatedM: number; durationS: number; movingS: number; gainM: number; lossM: number };

/** Sort and merge overlapping spans so a single forward sweep can answer "is this interval broken?". */
function disjoint(spans: Span[]): Span[] {
  const sorted = [...spans].sort((a, b) => a.from - b.from);
  const out: Span[] = [];
  for (const s of sorted) {
    const top = out.at(-1);
    if (top && s.from <= top.to) top.to = Math.max(top.to, s.to);
    else out.push({ from: s.from, to: s.to });
  }
  return out;
}

/** For each consecutive pair of points, whether a break lies between them. One pass over both lists. */
function brokenBetween(points: Point[], breaks: Span[]): boolean[] {
  const ds = disjoint(breaks);
  const out: boolean[] = [];
  let k = 0;
  for (let i = 1; i < points.length; i++) {
    const a = (points[i - 1] as Point).t, b = (points[i] as Point).t;
    while (k < ds.length && (ds[k] as Span).to <= a) k++;
    const s = ds[k];
    out.push(s !== undefined && s.from < b);
  }
  return out;
}

/** Split a track where a break (manual pause or unrepaired gap) lies between two points. */
export function pieces(points: Point[], breaks: Span[]): Point[][] {
  if (points.length === 0) return [];
  const broken = brokenBetween(points, breaks);
  const out: Point[][] = [[points[0] as Point]];
  for (let i = 1; i < points.length; i++) {
    if (broken[i - 1]) out.push([]);
    (out.at(-1) as Point[]).push(points[i] as Point);
  }
  return out;
}

/** Seconds of [from, to] covered by any of the spans, counting overlapping spans once. */
const overlapS = (spans: Span[], from: number, to: number) =>
  disjoint(spans).reduce((sum, s) => sum + Math.max(0, Math.min(s.to, to) - Math.max(s.from, from)), 0) / 1000;

/**
 * Seconds in gaps, beyond what pauses already cover. Moving time counts them (nobody knows if the person moved), but
 * the recorded distance doesn't, so a pace over the recorded distance has to leave them out.
 */
export const unrecordedS = (o: { pauses: Span[]; autoPauses: Span[]; gaps: Gap[] }): number => {
  const paused = [...o.pauses, ...o.autoPauses];
  return overlapS([...paused, ...o.gaps], 0, Number.POSITIVE_INFINITY) - overlapS(paused, 0, Number.POSITIVE_INFINITY);
};

/** What repaired gaps add, in metres. Always shown apart from the recorded distance, as estimated. */
export const estimatedM = (gaps: Gap[]): number => gaps.reduce((sum, g) => sum + (g.repair && g.repair !== "none" ? (g.addedM ?? 0) : 0), 0);

/**
 * Distance, climb and times for a recording. Distance sums consecutive points that both count for distance inside
 * one piece, so it never bridges a manual pause or any gap (a repaired gap's length is in `estimatedM` instead);
 * it does bridge an auto-pause. Moving time is duration minus manual pauses and auto-pauses.
 */
export function trackStats(points: Point[], o: { startedAt: number; endedAt: number; pauses: Span[]; autoPauses: Span[]; gaps: Gap[] }): TrackStats {
  const breaks: Span[] = [...o.pauses, ...o.gaps];
  let dist = 0, gainM = 0, lossM = 0;
  for (const piece of pieces(points, breaks)) {
    for (let i = 1; i < piece.length; i++) {
      const a = piece[i - 1] as Point, b = piece[i] as Point;
      if (countsForDistance(a.accuracy) && countsForDistance(b.accuracy)) dist += fixDistanceM(a, b);
    }
    const c = climb(piece.flatMap((p) => (p.ele === null ? [] : [p.ele])), 10);
    gainM += c.gainM;
    lossM += c.lossM;
  }
  const durationS = Math.max(0, (o.endedAt - o.startedAt) / 1000);
  const stopped = overlapS([...o.pauses, ...o.autoPauses], o.startedAt, o.endedAt);
  return {
    distanceM: dist,
    estimatedM: estimatedM(o.gaps),
    durationS,
    movingS: Math.max(0, durationS - stopped),
    gainM, lossM,
  };
}

export type Split = { n: number; distM: number; timeS: number; gainM: number; lossM: number };

/** One entry per `unitM` of distance (default 1 km), with the moving time, climb and descent inside it. The last may be partial. */
export function splits(points: Point[], pauses: Span[], unitM = 1000): Split[] {
  const out: Split[] = [];
  const broken = brokenBetween(points, pauses);
  // `eles` is the climb so far in this split since the last pause; `gainM` and `lossM` hold what came before that pause.
  let dist = 0, timeS = 0, gainM = 0, lossM = 0, eles: number[] = [];
  const first = points[0];
  if (first?.ele != null) eles.push(first.ele);
  const emit = (distM: number) => {
    const c = climb(eles, 10);
    out.push({ n: out.length + 1, distM, timeS, gainM: gainM + c.gainM, lossM: lossM + c.lossM });
    timeS = 0;
    gainM = 0;
    lossM = 0;
    eles = eles.slice(-1);
  };
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1] as Point, b = points[i] as Point;
    if (broken[i - 1]) {
      const c = climb(eles, 10);
      gainM += c.gainM;
      lossM += c.lossM;
      eles = b.ele === null ? [] : [b.ele];
      continue;
    }
    const dt = (b.t - a.t) / 1000;
    const d = countsForDistance(a.accuracy) && countsForDistance(b.accuracy) ? fixDistanceM(a, b) : 0;
    let usedS = 0, left = d;
    // A long leg can cross several unit boundaries: each split gets the time and climb of its own part of the leg.
    while (d > 0 && dist + left >= unitM) {
      const part = unitM - dist;
      const partS = (dt * part) / d;
      timeS += partS;
      usedS += partS;
      left -= part;
      dist = 0;
      if (a.ele !== null && b.ele !== null) eles.push(a.ele + ((b.ele - a.ele) * (d - left)) / d);
      emit(unitM);
    }
    dist += left;
    timeS += dt - usedS;
    if (b.ele !== null) eles.push(b.ele);
  }
  if (dist > 1) emit(dist);
  return out;
}

const MIN_PACE_DISTANCE_M = 10;

/**
 * Pace over the last `windowS` seconds (default 5 minutes), in seconds per km; null until there is enough to say.
 * Like distance, it skips any pair of points with a break (a manual pause or a gap) between them.
 */
export function recentPaceSPerKm(points: Point[], now: number, breaks: Span[] = [], windowS = 300): number | null {
  const from = now - windowS * 1000;
  const broken = brokenBetween(points, breaks);
  let dist = 0, timeS = 0;
  for (let i = points.length - 1; i > 0; i--) {
    const b = points[i] as Point, a = points[i - 1] as Point;
    if (a.t < from) break;
    if (broken[i - 1] || isGap(a.t, b.t) || !countsForDistance(a.accuracy) || !countsForDistance(b.accuracy)) continue;
    dist += fixDistanceM(a, b);
    timeS += (b.t - a.t) / 1000;
  }
  return dist < MIN_PACE_DISTANCE_M ? null : (timeS / dist) * 1000;
}
