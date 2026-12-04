// Community content: reviews (SPEC > Data model). Photos, lists, condition reports and moderation follow in later M3 plans.
import { sql } from "drizzle-orm";
import { check, customType, date, index, integer, jsonb, pgTable, text, timestamp, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { user } from "./auth-schema";
import { trails } from "./schema";

const at = (name: string) => timestamp(name, { withTimezone: true });
const tsvector = customType<{ data: string }>({ dataType: () => "tsvector" });

/** live: shown to everyone. pending: waiting for a moderator (only its author sees it). hidden: reported 3 times, waiting. removed: a moderator took it down. */
export const MODERATION_STATES = ["pending", "live", "hidden", "removed"] as const;
export type ModerationState = (typeof MODERATION_STATES)[number];
export const moderationState = (name = "moderation_state") => text(name, { enum: MODERATION_STATES }).notNull().default("pending");

export const reviews = pgTable(
  "reviews",
  {
    id: uuid("id").primaryKey(),
    trailId: uuid("trail_id")
      .notNull()
      .references(() => trails.id),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    rating: integer("rating").notNull(),
    body: text("body"),
    tags: jsonb("tags").$type<string[]>().notNull().default([]),
    conditions: jsonb("conditions").$type<string[]>().notNull().default([]),
    parking: text("parking"),
    difficultyFelt: text("difficulty_felt"),
    hikedOn: date("hiked_on").notNull(),
    activity: text("activity"),
    photoIds: jsonb("photo_ids").$type<string[]>().notNull().default([]),
    moderationState: moderationState(),
    /** Why it waits or was removed: automatic check reasons, or the moderator's reason. */
    moderationReasons: jsonb("moderation_reasons").$type<string[]>().notNull().default([]),
    license: text("license").notNull().default("CC-BY-SA-4.0"),
    search: tsvector("search").generatedAlwaysAs(sql`to_tsvector('english', coalesce(body, ''))`),
    createdAt: at("created_at").notNull().defaultNow(),
    updatedAt: at("updated_at").notNull().defaultNow(),
    deletedAt: at("deleted_at"),
  },
  (t) => [
    check("reviews_rating_range", sql`${t.rating} between 1 and 5`),
    // One review per person per trail per hike date (SPEC > Data model).
    uniqueIndex("reviews_one_per_hike").on(t.trailId, t.userId, t.hikedOn).where(sql`${t.deletedAt} is null`),
    index("reviews_trail_state_idx").on(t.trailId, t.moderationState, t.createdAt),
    index("reviews_search_idx").using("gin", t.search),
  ],
);

/** One sentence of an AI review summary and the reviews it draws on (by id). */
export type SummarySentence = { text: string; sources: string[] };

/**
 * The weekly AI review summary of a trail (SPEC > AI review summary). Written by the `summaries` job only for trails
 * with 10+ live reviews; every sentence cites the reviews it came from, checked before saving.
 */
export const reviewSummaries = pgTable("review_summaries", {
  trailId: uuid("trail_id")
    .primaryKey()
    .references(() => trails.id),
  sentences: jsonb("sentences").$type<SummarySentence[]>().notNull(),
  /** How many live reviews there were when it was written ("from N reviews"). */
  reviewCount: integer("review_count").notNull(),
  /** The newest review it saw: the job only rewrites a summary when there's a newer one. */
  newestReviewAt: at("newest_review_at").notNull(),
  model: text("model").notNull(),
  updatedAt: at("updated_at").notNull().defaultNow(),
});
