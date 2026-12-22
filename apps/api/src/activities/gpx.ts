import { APP_NAME } from "@trailaroo/core";
import { SYDNEY_TZ } from "@trailaroo/core/alerts";
import { activityToGpx } from "@trailaroo/core/exports";
import type { Activity, Gap, Point, Span } from "@trailaroo/core/recording";
import { gapSchema, spanSchema } from "@trailaroo/core/recording-schemas";
import type { ActivityRow, Db } from "@trailaroo/db";
import { z } from "zod";
import { breaksOf, pointPages } from "./finish";

type Row = Pick<ActivityRow, "id" | "activity" | "name" | "pauses" | "gaps" | "startedAt">;

/** A recording's points (read a page at a time) and its GPX. */
export async function trackOf(db: Db, a: Row): Promise<{ points: Point[]; gpx: string; statBreaks: Span[] }> {
  const points: Point[] = [];
  for await (const page of pointPages(db, a.id)) points.push(...page);
  const pauses = z.array(spanSchema).parse(a.pauses);
  const gaps = z.array(gapSchema).parse(a.gaps) as Gap[];
  // A gap filled along the trail has no points of its own here, so the track stops and starts again: joined up, it would
  // be a straight line across country for the next person to follow.
  const breaks = [...breaksOf(pauses, gaps), ...gaps.filter((g) => g.repair === "trail")];
  const activity = a.activity as Activity;
  return { points, gpx: activityToGpx({ name: a.name ?? activity, activity, points, breaks }, { appName: APP_NAME }), statBreaks: [...pauses, ...gaps] };
}

/** `<name or activity>-<YYYY-MM-DD>.<ext>`, safe to put in a header (letters, digits, dots, dashes only). */
export function activityFile(a: Pick<Row, "name" | "activity" | "startedAt">, ext: "gpx" | "fit"): string {
  const base = (a.name ?? "").normalize("NFKD").replace(/[^A-Za-z0-9._-]+/g, "-").replace(/^[-.]+|[-.]+$/g, "").slice(0, 60) || a.activity;
  // en-CA formats as YYYY-MM-DD; the day is the launch region's, so an early-morning start isn't dated yesterday.
  const day = new Intl.DateTimeFormat("en-CA", { timeZone: SYDNEY_TZ, year: "numeric", month: "2-digit", day: "2-digit" }).format(a.startedAt ?? new Date(0));
  return `${base}-${day}.${ext}`;
}
