import { countsForDistance, type Gap, type Point, pieces, type Span, trackStats } from "@trailaroo/core/recording";
import { gapSchema, spanSchema } from "@trailaroo/core/recording-schemas";
import { activities, activityPoints, and, asc, type Db, eq, gt, isNull, sql } from "@trailaroo/db";
import { z } from "zod";

/** Climb from a terrain model (arrives with Task 9); null means it has no answer, so the GPS heights are used. */
export type Terrain = { climb(pieces: Point[][]): Promise<{ gainM: number; lossM: number } | null> };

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
export async function finishActivity(db: Db, id: string, terrain?: Terrain): Promise<void> {
  const [row] = await db.select().from(activities).where(and(eq(activities.id, id), isNull(activities.deletedAt)));
  if (!row?.startedAt || !row.endedAt) return;
  const points: Point[] = [];
  for await (const page of pointPages(db, id)) points.push(...page);

  const pauses = z.array(spanSchema).parse(row.pauses);
  const autoPauses = z.array(spanSchema).parse(row.autoPauses);
  const gaps: Gap[] = z.array(gapSchema).parse(row.gaps);
  const stats = trackStats(points, { startedAt: row.startedAt.getTime(), endedAt: row.endedAt.getTime(), pauses, autoPauses, gaps });

  // The line is broken at manual pauses and gaps nobody repaired; a repaired gap is drawn straight across.
  const breaks: Span[] = [...pauses, ...gaps.filter((g) => !g.repair || g.repair === "none")];
  const lines = pieces(points.filter((p) => countsForDistance(p.accuracy)), breaks).filter((piece) => piece.length >= 2);
  const geom = lines.length
    ? sql`ST_SetSRID(ST_GeomFromGeoJSON(${JSON.stringify({ type: "MultiLineString", coordinates: lines.map((piece) => piece.map((p) => [p.lon, p.lat, p.ele ?? 0])) })}), 4326)`
    : null;

  let climb: { gainM: number; lossM: number } | null = null;
  let climbSource: "terrain" | "gps" | null = null;
  const fromTerrain = terrain ? await terrain.climb(pieces(points, breaks)) : null;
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
