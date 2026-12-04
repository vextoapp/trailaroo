// Community photos (SPEC > Data model > photos; Privacy > Photo metadata).
import { customType, index, integer, jsonb, pgTable, text, timestamp, uuid } from "drizzle-orm/pg-core";
import { user } from "./auth-schema";
import { moderationState } from "./community-schema";
import { trails } from "./schema";

const at = (name: string) => timestamp(name, { withTimezone: true });
const point = customType<{ data: string; driverData: string }>({ dataType: () => "geometry(Point, 4326)" });

export const PHOTO_LICENCES = ["CC-BY-SA-4.0", "CC-BY-4.0"] as const;
export type PhotoLicence = (typeof PHOTO_LICENCES)[number];

export const photos = pgTable(
  "photos",
  {
    id: uuid("id").primaryKey(),
    ownerId: text("owner_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    trailId: uuid("trail_id").references(() => trails.id),
    /** What the photo belongs to once attached (a review or a condition report); null while it's only uploaded. */
    parentType: text("parent_type", { enum: ["review", "condition"] }),
    parentId: uuid("parent_id"),
    width: integer("width").notNull(),
    height: integer("height").notNull(),
    /** A 16 px wide WebP as a data URL, shown blurred while the photo loads. */
    placeholder: text("placeholder").notNull(),
    altText: text("alt_text").notNull(),
    license: text("license", { enum: PHOTO_LICENCES }).notNull().default("CC-BY-SA-4.0"),
    /** Kept only when the uploader pins the photo to the trail; otherwise the location is discarded on upload. */
    point: point("point"),
    takenAt: at("taken_at"),
    moderationState: moderationState(),
    moderationReasons: jsonb("moderation_reasons").$type<string[]>().notNull().default([]),
    createdAt: at("created_at").notNull().defaultNow(),
    deletedAt: at("deleted_at"),
  },
  (t) => [index("photos_parent_idx").on(t.parentType, t.parentId), index("photos_owner_idx").on(t.ownerId, t.createdAt)],
);
