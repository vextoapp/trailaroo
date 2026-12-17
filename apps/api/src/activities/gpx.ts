import { APP_NAME } from "@trailaroo/core";
import { activityToGpx } from "@trailaroo/core/exports";
import type { Activity, Gap, Point } from "@trailaroo/core/recording";
import { gapSchema, spanSchema } from "@trailaroo/core/recording-schemas";
import type { activities, Db } from "@trailaroo/db";
import { z } from "zod";
import { breaksOf, pointPages } from "./finish";

type Row = typeof activities.$inferSelect;

/** A recording's points (read a page at a time) and its GPX. */
export async function trackOf(db: Db, a: Row): Promise<{ points: Point[]; gpx: string }> {
  const points: Point[] = [];
  for await (const page of pointPages(db, a.id)) points.push(...page);
  const breaks = breaksOf(z.array(spanSchema).parse(a.pauses), z.array(gapSchema).parse(a.gaps) as Gap[]);
  const activity = a.activity as Activity;
  return { points, gpx: activityToGpx({ name: a.name ?? activity, activity, points, breaks }, { appName: APP_NAME }) };
}

/** `<name or activity>-<YYYY-MM-DD>.<ext>`, safe to put in a header (letters, digits, dots, dashes only). */
export function activityFile(a: Pick<Row, "name" | "activity" | "startedAt">, ext: "gpx" | "fit"): string {
  const base = (a.name ?? "").normalize("NFKD").replace(/[^A-Za-z0-9._-]+/g, "-").replace(/^[-.]+|[-.]+$/g, "").slice(0, 60) || a.activity;
  const day = (a.startedAt ?? new Date(0)).toISOString().slice(0, 10);
  return `${base}-${day}.${ext}`;
}
