import { climb as climbOf, sampleLine } from "@trailaroo/core/elevation";
import { lineLengthM, type Position } from "@trailaroo/core/geo";
import { followTrailOf, type Repaired, repairer, repairLine } from "@trailaroo/core/navigation";
import { countsForDistance, type Gap, type Point, pieces, type Span, trackStats } from "@trailaroo/core/recording";
import { gapSchema, spanSchema } from "@trailaroo/core/recording-schemas";
import { activities, activityPoints, and, asc, type Db, eq, gt, isNull, sql, trails } from "@trailaroo/db";
import { z } from "zod";
import { getTrail } from "../trails";
import type { Terrain } from "./terrain";

/** How far apart the ground heights are read along a track, and how long all of them may take for one finish. */
const STEP_M = 25;
export const TERRAIN_TIMEOUT_MS = 10_000;
/**
 * The most ground heights one finish reads: 500 km at 25 m, far more than a 12-hour hike or ride. A longer track
 * (which only a made-up upload can have) keeps the phone's climb, since sampling it would tie up the shared API.
 */
export const MAX_TERRAIN_SAMPLES = 20_000;

/**
 * Climb from ground heights along each piece of the track. Null when any place has no terrain data, the terrain read
 * fails, or it takes longer than `timeoutMs` (the finish request waits for it).
 */
async function terrainClimb(lines: Point[][], terrain: Terrain, timeoutMs: number): Promise<{ gainM: number; lossM: number } | null> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let expired = false;
  const timeout = new Promise<null>((resolve) => {
    timer = setTimeout(() => {
      expired = true;
      resolve(null);
    }, timeoutMs);
  });
  const tracks = lines.map((piece) => piece.map((p): Position => [p.lon, p.lat]));
  // Counted before any sample is made: the samples of one long line are all made at once.
  const samples = tracks.reduce((n, t) => n + lineLengthM(t) / STEP_M + 2, 0);
  if (samples > MAX_TERRAIN_SAMPLES) return null;
  const sample = async () => {
    let gainM = 0, lossM = 0, any = false;
    for (const track of tracks) {
      const elevs: number[] = [];
      for (const s of sampleLine(track, STEP_M)) {
        if (expired) return null; // stop reading once the finish has given up
        const e = await terrain.elevationAt(s.at);
        if (e === null) return null;
        elevs.push(e);
      }
      if (!elevs.length) continue;
      const c = climbOf(elevs);
      gainM += c.gainM;
      lossM += c.lossM;
      any = true;
    }
    return any ? { gainM, lossM } : null;
  };
  try {
    return await Promise.race([sample().catch(() => null), timeout]);
  } finally {
    clearTimeout(timer);
  }
}

/** The largest number a Postgres `integer` holds. Only a made-up upload has gaps that add up to more (2 million km). */
const INTEGER_MAX = 2_147_483_647;

/** Where a track is broken: manual pauses and gaps nobody repaired, or that couldn't be (a finish gives every repair its length). */
export const breaksOf = (pauses: Span[], gaps: Gap[]): Span[] => [...pauses, ...gaps.filter((g) => !g.repair || g.repair === "none" || g.addedM === undefined)];

/** Gaps as the hiker chose to repair them, without the lengths: those are worked out here, never taken from the phone. `repairs` are applied over them. */
export function choices(gaps: unknown, repairs: Required<Pick<Gap, "from" | "repair">>[] = []): unknown {
  if (!Array.isArray(gaps)) return gaps;
  const chosen = new Map(repairs.map((r) => [r.from, r.repair]));
  return gaps.map(({ addedM: _, ...g }: Gap) => ({ ...g, ...(chosen.has(g.from) && { repair: chosen.get(g.from) }) }));
}

/** The most repairing done in one go before other requests get a turn. */
const REPAIR_SLICE_MS = 20;

/**
 * Each gap with the length its repair adds, and the lines that fill the ones repaired along the trail. A repair along
 * the trail that can't be made keeps the hiker's choice but gets no length, so it counts as a gap left open.
 */
async function repairGaps(db: Db, gaps: Gap[], slug: string | null): Promise<{ gaps: Gap[]; fills: { gap: Gap; line: Position[] }[] }> {
  const onTrail = gaps.some((g) => g.repair === "trail");
  const trail = onTrail && slug ? await getTrail(db, slug) : undefined;
  const alongTrail = trail && repairer(followTrailOf(trail));
  const out: Gap[] = [], fills: { gap: Gap; line: Position[] }[] = [];
  let since = performance.now();
  for (const { addedM: _, ...gap } of gaps) {
    let made: Repaired | null | undefined;
    if (gap.repair === "straight") made = repairLine(gap, "straight");
    else if (gap.repair === "trail") made = alongTrail?.(gap);
    if (gap.repair === "trail" && made) fills.push({ gap, line: made.line });
    out.push(made ? { ...gap, addedM: made.addedM } : gap);
    if (performance.now() - since > REPAIR_SLICE_MS) {
      await new Promise((resolve) => setImmediate(resolve));
      since = performance.now();
    }
  }
  return { gaps: out, fills };
}

/** The points of the lines that fill gaps, at times spread over each gap, so they fall in place between the recorded ones. */
const fillPoints = (fills: { gap: Gap; line: Position[] }[]): Point[] =>
  fills.flatMap(({ gap, line }) =>
    line.map(([lon, lat], k) => ({ seq: -1, t: gap.from + ((gap.to - gap.from) * (k + 1)) / (line.length + 1), lon, lat, ele: null, accuracy: 0, speed: null })),
  );

/**
 * Erases a recording the way a delete does: points, track, last position, stats, notes and marks go; the row stays
 * as a tombstone so a late upload from the phone gets a 410. Call inside a transaction that holds the row lock.
 */
export async function clearActivity(db: Db, id: string, deletedAt: Date | null): Promise<void> {
  await db.delete(activityPoints).where(eq(activityPoints.activityId, id));
  await db
    .update(activities)
    .set({ geom: null, lastPosition: null, lastPointAt: null, durationS: null, movingS: null, distanceM: null, estimatedM: null, gainM: null, lossM: null, climbSource: null, pauses: [], autoPauses: [], gaps: [], waypoints: [], name: null, note: null, deletedAt: deletedAt ?? sql`now()`, updatedAt: sql`now()` })
    .where(eq(activities.id, id));
}

const PAGE = 5000;

/** A recording's points in seq order, read a page at a time so a 12-hour hike never needs one huge query. */
export async function* pointPages(db: Db, id: string): AsyncGenerator<Point[]> {
  let after = -1;
  for (;;) {
    const rows = await db
      .select({ seq: activityPoints.seq, t: activityPoints.t, lon: activityPoints.lon, lat: activityPoints.lat, ele: activityPoints.ele, accuracy: activityPoints.accuracy, speed: activityPoints.speed })
      .from(activityPoints)
      .where(and(eq(activityPoints.activityId, id), gt(activityPoints.seq, after)))
      .orderBy(asc(activityPoints.seq))
      .limit(PAGE);
    if (rows.length === 0) return;
    yield rows.map((r) => ({ ...r, t: r.t.getTime() }));
    after = (rows.at(-1) as { seq: number }).seq;
    if (rows.length < PAGE) return;
  }
}

/** The same JSON whatever order its keys are in (jsonb stores them in its own order). */
export const sameJson = (a: unknown, b: unknown): boolean => {
  const canon = (v: unknown) => JSON.stringify(v, (_, x) => (x && typeof x === "object" && !Array.isArray(x) ? Object.fromEntries(Object.entries(x).sort(([k], [l]) => (k < l ? -1 : 1))) : x));
  return canon(a) === canon(b);
};

/** What a finish is worked out from. When none of it changes, the stats already stored stand. */
const inputs = { endedAt: activities.endedAt, pauses: activities.pauses, autoPauses: activities.autoPauses, gaps: activities.gaps };
type Inputs = { endedAt: Date | null; pauses: unknown; autoPauses: unknown; gaps: unknown };
const sameInputs = (a: Inputs, b: Inputs) => a.endedAt?.getTime() === b.endedAt?.getTime() && sameJson(a.pauses, b.pauses) && sameJson(a.autoPauses, b.autoPauses) && sameJson(a.gaps, b.gaps);
const pointTotal = sql<number>`(select count(*)::int from ${activityPoints} where ${activityPoints.activityId} = ${activities.id})`;

/** A finish that keeps meeting newer changes gives up after this many tries. */
const FINISH_TRIES = 3;

/**
 * Works out a finished recording's stats and track from its saved points. Safe to run again. The slow part (reading
 * the terrain) runs without holding the row; the result is written under the row lock only if the recording, its
 * points and its pauses are still what it was worked out from, and it isn't deleted. If the terrain can't be read
 * now, a climb measured on the terrain before is kept rather than swapped for the phone's heights.
 * False when it gave up: the stats are still marked out of date, and the request has to be sent again.
 */
export async function finishActivity(db: Db, id: string, terrain?: Terrain, terrainTimeoutMs = TERRAIN_TIMEOUT_MS): Promise<boolean> {
  for (let attempt = 0; attempt < FINISH_TRIES; attempt++) {
    const [row] = await db
      .select({ ...inputs, startedAt: activities.startedAt, climbSource: activities.climbSource, gainM: activities.gainM, lossM: activities.lossM, n: pointTotal, slug: trails.slug })
      .from(activities)
      .leftJoin(trails, eq(trails.id, activities.trailId))
      .where(and(eq(activities.id, id), isNull(activities.deletedAt)));
    if (!row?.startedAt || !row.endedAt) return true; // deleted, or not finished: nothing to write
    const points: Point[] = [];
    for await (const page of pointPages(db, id)) points.push(...page);

    const pauses = z.array(spanSchema).parse(row.pauses);
    const autoPauses = z.array(spanSchema).parse(row.autoPauses);
    const { gaps, fills } = await repairGaps(db, z.array(gapSchema).parse(row.gaps), row.slug);
    const stats = trackStats(points, { startedAt: row.startedAt.getTime(), endedAt: row.endedAt.getTime(), pauses, autoPauses, gaps });

    const breaks = breaksOf(pauses, gaps);
    // Fixes too inaccurate to count for distance are left out of the track and the terrain climb alike.
    const recorded = points.filter((p) => countsForDistance(p.accuracy));
    const counted = fills.length ? [...recorded, ...fillPoints(fills)].sort((a, b) => a.t - b.t) : recorded;
    const lines = pieces(counted, breaks).filter((piece) => piece.length >= 2);
    const geom = lines.length
      ? sql`ST_SetSRID(ST_GeomFromGeoJSON(${JSON.stringify({ type: "MultiLineString", coordinates: lines.map((piece) => piece.map((p) => [p.lon, p.lat, p.ele ?? 0])) })}), 4326)`
      : null;

    let climb: { gainM: number; lossM: number } | null = null;
    let climbSource: "terrain" | "gps" | null = null;
    const fromTerrain = terrain ? await terrainClimb(pieces(counted, breaks), terrain, terrainTimeoutMs) : null;
    if (fromTerrain) {
      climb = fromTerrain;
      climbSource = "terrain";
    } else if (row.climbSource === "terrain" && row.gainM !== null && row.lossM !== null) {
      climb = { gainM: row.gainM, lossM: row.lossM };
      climbSource = "terrain";
    } else if (points.some((p) => p.ele !== null)) {
      climb = { gainM: stats.gainM, lossM: stats.lossM };
      climbSource = "gps";
    }

    const written = await db.transaction(async (tx) => {
      const [now] = await tx.select({ ...inputs, deletedAt: activities.deletedAt, n: pointTotal }).from(activities).where(eq(activities.id, id)).for("update");
      if (!now || now.deletedAt) return true; // deleted meanwhile: nothing to write
      if (now.n !== row.n || !sameInputs(now, row)) return false; // changed meanwhile: work it out again
      await tx
        .update(activities)
        .set({
          durationS: Math.round(stats.durationS),
          movingS: Math.round(stats.movingS),
          distanceM: Math.round(stats.distanceM),
          estimatedM: Math.min(INTEGER_MAX, Math.round(stats.estimatedM)),
          gainM: climb && Math.round(climb.gainM),
          lossM: climb && Math.round(climb.lossM),
          climbSource,
          gaps,
          geom,
          updatedAt: sql`now()`,
        })
        .where(eq(activities.id, id));
      return true;
    });
    if (written) return true;
  }
  return false;
}
