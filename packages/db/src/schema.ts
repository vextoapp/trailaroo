import type { Trail, TrailPhoto } from "@trailaroo/core";
import { bigint, customType, date, index, integer, jsonb, pgTable, real, text, timestamp, uuid } from "drizzle-orm/pg-core";

/** PostGIS geometry in EPSG:4326. Written with ST_GeomFromGeoJSON and read with ST_AsGeoJSON, never selected as-is. */
const geometry4326 = (kind: "MultiLineString" | "Point") =>
  customType<{ data: string; driverData: string }>({ dataType: () => `geometry(${kind}, 4326)` });
const multiLineString = geometry4326("MultiLineString");
const point = geometry4326("Point");

const timestamps = {
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
};

/** Community edits accepted by moderators, applied over the imported data when trails are read. Re-imports never touch them. */
export type TrailOverrides = Partial<Pick<Trail, "name" | "description">> & {
  /** Who wrote the community description (shown with CC BY-SA); absent while the description comes from map data. */
  descriptionBy?: string[];
  /** The edit suggestion the description came from, so a moderator can take it back. */
  descriptionSuggestion?: string;
};
export type CommunityTag = { tag: string; count: number };

export const trails = pgTable(
  "trails",
  {
    /** The pipeline's stable UUIDv7 (packages/core/data/trail-ids.json). */
    id: uuid("id").primaryKey(),
    osmId: bigint("osm_id", { mode: "number" }).notNull().unique(),
    slug: text("slug").notNull().unique(),
    /** "closed" once the trail leaves the OSM import: hidden from lists, kept so its reviews keep their trail. */
    status: text("status", { enum: ["published", "closed"] }).notNull().default("published"),
    /** The imported record, exactly as in trails.json (ODbL). The import owns it. */
    data: jsonb("data").$type<Trail>().notNull(),
    /** Curated Wikimedia Commons photos (packages/core/data/trail-photos.json). */
    photos: jsonb("photos").$type<TrailPhoto[]>().notNull().default([]),
    geom: multiLineString("geom").notNull(),
    start: point("start").notNull(),
    importedAt: date("imported_at").notNull(),
    ratingAvg: real("rating_avg"),
    ratingCount: integer("rating_count").notNull().default(0),
    communityTags: jsonb("community_tags").$type<CommunityTag[]>().notNull().default([]),
    overrides: jsonb("overrides").$type<TrailOverrides>().notNull().default({}),
    ...timestamps,
  },
  (t) => [index("trails_geom_idx").using("gist", t.geom), index("trails_start_idx").using("gist", t.start)],
);

/** Every change to a trail's data, for history and rollback (SPEC > Data model). */
export const trailVersions = pgTable("trail_versions", {
  id: uuid("id").primaryKey(),
  trailId: uuid("trail_id")
    .notNull()
    .references(() => trails.id),
  /** What the trail looked like before this change. */
  previous: jsonb("previous").$type<{ data?: Trail; overrides?: TrailOverrides }>().notNull(),
  reason: text("reason", { enum: ["osm-import", "community-edit", "rollback"] }).notNull(),
  editorId: text("editor_id"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export * from "./auth-schema";
export * from "./community-schema";
export * from "./conditions-schema";
export * from "./lists-schema";
export * from "./moderation-schema";
export * from "./ops-schema";
export * from "./photos-schema";
