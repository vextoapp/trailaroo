// Community condition and water reports (SPEC > Data model > condition_reports).
import { boolean, index, integer, jsonb, pgTable, primaryKey, text, timestamp, uuid } from "drizzle-orm/pg-core";
import { user } from "./auth-schema";
import { moderationState } from "./community-schema";
import { trails } from "./schema";

const at = (name: string) => timestamp(name, { withTimezone: true });

export const conditionReports = pgTable(
  "condition_reports",
  {
    id: uuid("id").primaryKey(),
    trailId: uuid("trail_id")
      .notNull()
      .references(() => trails.id),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    kind: text("kind", { enum: ["condition", "water"] }).notNull(),
    type: text("type").notNull(),
    note: text("note"),
    /** For water reports: the OSM id of the trail's water point ("n123"). */
    waterPoi: text("water_poi"),
    photoId: uuid("photo_id"),
    moderationState: moderationState(),
    moderationReasons: jsonb("moderation_reasons").$type<string[]>().notNull().default([]),
    /** From a New member and not yet confirmed by a Trusted member: shown, marked "unconfirmed". */
    unconfirmed: boolean("unconfirmed").notNull().default(true),
    /** Reported 3 times but a safety report: still shown, marked "disputed" until a moderator decides. */
    disputed: boolean("disputed").notNull().default(false),
    confirmations: integer("confirmations").notNull().default(0),
    /** null: shows until cleared (closures). */
    expiresAt: at("expires_at"),
    clearedAt: at("cleared_at"),
    clearedBy: text("cleared_by"),
    createdAt: at("created_at").notNull().defaultNow(),
    updatedAt: at("updated_at").notNull().defaultNow(),
    deletedAt: at("deleted_at"),
  },
  (t) => [index("condition_reports_trail_idx").on(t.trailId, t.createdAt)],
);

/** One "Still there" or "Gone now" per person per report. */
export const conditionVotes = pgTable(
  "condition_votes",
  {
    reportId: uuid("report_id")
      .notNull()
      .references(() => conditionReports.id, { onDelete: "cascade" }),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    vote: text("vote", { enum: ["still", "gone"] }).notNull(),
    createdAt: at("created_at").notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.reportId, t.userId] })],
);
