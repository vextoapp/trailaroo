// Recorded hikes, saved to the signed-in hiker's account as they go (SPEC > M4 > Record).
// Geometry is EPSG:4326, distances in metres, times in seconds.

import { getTableColumns } from "drizzle-orm";
import { boolean, doublePrecision, index, integer, jsonb, pgTable, primaryKey, real, text, timestamp, uuid } from "drizzle-orm/pg-core";
import { user } from "./auth-schema";
import { geometry4326 } from "./geometry";
import { trails } from "./schema";

const at = (name: string) => timestamp(name, { withTimezone: true });
const lineZ = geometry4326("MultiLineStringZ");
const point = geometry4326("Point");

export const CLIMB_SOURCES = ["terrain", "gps"] as const;
export type ClimbSource = (typeof CLIMB_SOURCES)[number];

export const activities = pgTable(
  "activities",
  {
    id: uuid("id").primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    trailId: uuid("trail_id").references(() => trails.id),
    activity: text("activity").notNull(),
    startedAt: at("started_at"),
    endedAt: at("ended_at"),
    durationS: integer("duration_s"),
    movingS: integer("moving_s"),
    distanceM: integer("distance_m"),
    estimatedM: integer("estimated_m"),
    gainM: integer("gain_m"),
    lossM: integer("loss_m"),
    climbSource: text("climb_source", { enum: CLIMB_SOURCES }),
    geom: lineZ("geom"),
    pauses: jsonb("pauses").notNull().default([]),
    autoPauses: jsonb("auto_pauses").notNull().default([]),
    gaps: jsonb("gaps").notNull().default([]),
    waypoints: jsonb("waypoints").notNull().default([]),
    name: text("name"),
    note: text("note"),
    source: text("source").notNull().default("web"),
    lastPointAt: at("last_point_at"),
    lastPosition: point("last_position"),
    /** True means this hike is not left out of shared data; the account-level opt-in is separate. */
    contributes: boolean("contributes").notNull().default(true),
    visibility: text("visibility").notNull().default("private"),
    license: text("license").notNull().default("CC-BY-SA-4.0"),
    createdAt: at("created_at").notNull().defaultNow(),
    updatedAt: at("updated_at").notNull().defaultNow(),
    deletedAt: at("deleted_at"),
  },
  (t) => [index("activities_user_started_idx").on(t.userId, t.startedAt.desc())],
);

export const activityPoints = pgTable(
  "activity_points",
  {
    activityId: uuid("activity_id")
      .notNull()
      .references(() => activities.id, { onDelete: "cascade" }),
    seq: integer("seq").notNull(),
    t: at("t").notNull(),
    lon: doublePrecision("lon").notNull(),
    lat: doublePrecision("lat").notNull(),
    ele: real("ele"),
    accuracy: real("accuracy").notNull(),
    speed: real("speed"),
  },
  (t) => [primaryKey({ columns: [t.activityId, t.seq] })],
);

const { geom: _geom, lastPosition: _lastPosition, ...plainColumns } = getTableColumns(activities);
/** Every activities column but the two geometries (the track and last position), for reads that use neither. */
export const activityColumns = plainColumns;
export type ActivityRow = Omit<typeof activities.$inferSelect, "geom" | "lastPosition">;
