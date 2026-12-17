import { climb as climbOf, sampleLine } from "@trailaroo/core/elevation";
import type { Position } from "@trailaroo/core/geo";
import { countsForDistance, type Gap, type Point, pieces, type Span, trackStats } from "@trailaroo/core/recording";
import { gapSchema, spanSchema } from "@trailaroo/core/recording-schemas";
import { activities, activityPoints, and, asc, type Db, eq, gt, isNull, sql } from "@trailaroo/db";
import { z } from "zod";
import type { Terrain } from "./terrain";

/** How far apart the ground heights are read along a track, and how long all of them may take for one finish. */
const STEP_M = 25;
export const TERRAIN_TIMEOUT_MS = 10_000;

/**
 * Climb from ground heights along each piece of the track. Null when any place has no terrain data, the terrain read
 * fails, or it takes longer than `timeoutMs` (the caller holds a row lock, so a slow network read must not hang it).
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
  const sample = async () => {
    let gainM = 0, lossM = 0, any = false;
    for (const piece of lines) {
      const elevs: number[] = [];
      for (const s of sampleLine(piece.map((p): Position => [p.lon, p.lat]), STEP_M)) {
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

/** Where a track is broken: manual pauses and gaps nobody repaired (a repaired gap is drawn straight across). */
export const breaksOf = (pauses: Span[], gaps: Gap[]): Span[] => [...pauses, ...gaps.filter((g) => !g.repair || g.repair === "none")];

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

/** Works out a finished recording's stats and track from its saved points. Safe to run again. */
export async function finishActivity(db: Db, id: string, terrain?: Terrain, terrainTimeoutMs = TERRAIN_TIMEOUT_MS): Promise<void> {
  const [row] = await db.select().from(activities).where(and(eq(activities.id, id), isNull(activities.deletedAt)));
  if (!row?.startedAt || !row.endedAt) return;
  const points: Point[] = [];
  for await (const page of pointPages(db, id)) points.push(...page);

  const pauses = z.array(spanSchema).parse(row.pauses);
  const autoPauses = z.array(spanSchema).parse(row.autoPauses);
  const gaps: Gap[] = z.array(gapSchema).parse(row.gaps);
  const stats = trackStats(points, { startedAt: row.startedAt.getTime(), endedAt: row.endedAt.getTime(), pauses, autoPauses, gaps });

  const breaks = breaksOf(pauses, gaps);
  const lines = pieces(points.filter((p) => countsForDistance(p.accuracy)), breaks).filter((piece) => piece.length >= 2);
  const geom = lines.length
    ? sql`ST_SetSRID(ST_GeomFromGeoJSON(${JSON.stringify({ type: "MultiLineString", coordinates: lines.map((piece) => piece.map((p) => [p.lon, p.lat, p.ele ?? 0])) })}), 4326)`
    : null;

  let climb: { gainM: number; lossM: number } | null = null;
  let climbSource: "terrain" | "gps" | null = null;
  const fromTerrain = terrain ? await terrainClimb(pieces(points, breaks), terrain, terrainTimeoutMs) : null;
  if (fromTerrain) {
    climb = fromTerrain;
    climbSource = "terrain";
  } else if (points.some((p) => p.ele !== null)) {
    climb = { gainM: stats.gainM, lossM: stats.lossM };
    climbSource = "gps";
  }

  await db
    .update(activities)
    .set({
      durationS: Math.round(stats.durationS),
      movingS: Math.round(stats.movingS),
      distanceM: Math.round(stats.distanceM),
      estimatedM: Math.round(stats.estimatedM),
      gainM: climb && Math.round(climb.gainM),
      lossM: climb && Math.round(climb.lossM),
      climbSource,
      geom,
      updatedAt: sql`now()`,
    })
    .where(and(eq(activities.id, id), isNull(activities.deletedAt)));
}
