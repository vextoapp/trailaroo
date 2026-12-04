// Reports, edit suggestions and the moderation log (SPEC > Community, moderation, trust and safety).

import { sql } from "drizzle-orm";
import { index, jsonb, pgTable, text, timestamp, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { user } from "./auth-schema";
import { trails } from "./schema";

const at = (name: string) => timestamp(name, { withTimezone: true });

export const REPORT_TARGETS = ["trail", "review", "photo", "condition", "description", "user", "list"] as const;
export type ReportTarget = (typeof REPORT_TARGETS)[number];
export const REPORT_REASONS = ["wrong_info", "closed", "hazard", "duplicate", "spam", "abuse", "privacy", "other"] as const;

/** Anyone signed in can report anything; three different people hide most content until a moderator decides. */
export const reports = pgTable(
  "reports",
  {
    id: uuid("id").primaryKey(),
    reporterId: text("reporter_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    targetType: text("target_type", { enum: REPORT_TARGETS }).notNull(),
    targetId: text("target_id").notNull(),
    reason: text("reason", { enum: REPORT_REASONS }).notNull(),
    note: text("note"),
    state: text("state", { enum: ["open", "upheld", "dismissed"] }).notNull().default("open"),
    decidedBy: text("decided_by"),
    decidedAt: at("decided_at"),
    createdAt: at("created_at").notNull().defaultNow(),
  },
  (t) => [
    index("reports_target_idx").on(t.targetType, t.targetId, t.state),
    uniqueIndex("reports_one_open_per_person").on(t.reporterId, t.targetType, t.targetId).where(sql`${t.state} = 'open'`),
  ],
);

export const SUGGESTION_FIELDS = ["name", "difficulty", "description", "closure", "facilities"] as const;
export type SuggestionField = (typeof SUGGESTION_FIELDS)[number];

/** Suggested changes to a trail page. Trusted members' description edits go live at once, with a 48-hour review window. */
export const editSuggestions = pgTable(
  "edit_suggestions",
  {
    id: uuid("id").primaryKey(),
    trailId: uuid("trail_id")
      .notNull()
      .references(() => trails.id),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    field: text("field", { enum: SUGGESTION_FIELDS }).notNull(),
    value: text("value").notNull(),
    reason: text("reason"),
    /** pending: waits for a moderator. live: applied, inside its review window. accepted / rejected: decided. */
    state: text("state", { enum: ["pending", "live", "accepted", "rejected"] }).notNull().default("pending"),
    moderationReasons: jsonb("moderation_reasons").$type<string[]>().notNull().default([]),
    reviewWindowEndsAt: at("review_window_ends_at"),
    decidedBy: text("decided_by"),
    decidedAt: at("decided_at"),
    createdAt: at("created_at").notNull().defaultNow(),
  },
  (t) => [index("edit_suggestions_state_idx").on(t.state, t.createdAt)],
);

/** Every moderation decision, for the log and appeals (SPEC: "Every decision is logged and can be appealed"). */
export const moderationActions = pgTable(
  "moderation_actions",
  {
    id: uuid("id").primaryKey(),
    moderatorId: text("moderator_id").references(() => user.id, { onDelete: "set null" }),
    targetType: text("target_type").notNull(),
    targetId: text("target_id").notNull(),
    action: text("action", { enum: ["approve", "remove", "restore", "hide", "dispute", "accept", "reject", "ban", "grant_steward", "revoke_steward", "dismiss_reports", "confirm", "clear", "keep"] }).notNull(),
    reason: text("reason"),
    note: text("note"),
    /** "system" for automatic actions (three reports). */
    by: text("by", { enum: ["moderator", "system"] }).notNull().default("moderator"),
    createdAt: at("created_at").notNull().defaultNow(),
  },
  (t) => [index("moderation_actions_target_idx").on(t.targetType, t.targetId), index("moderation_actions_created_idx").on(t.createdAt)],
);

/** An author asks for a removal to be looked at again: once per item, decided by a different moderator where possible. */
export const appeals = pgTable(
  "appeals",
  {
    id: uuid("id").primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    targetType: text("target_type").notNull(),
    targetId: text("target_id").notNull(),
    message: text("message").notNull(),
    state: text("state", { enum: ["open", "restored", "kept"] }).notNull().default("open"),
    /** Who removed it (from the moderation log), so someone else decides the appeal when there's anyone else. */
    removedBy: text("removed_by"),
    decidedBy: text("decided_by"),
    decidedAt: at("decided_at"),
    note: text("note"),
    createdAt: at("created_at").notNull().defaultNow(),
  },
  (t) => [uniqueIndex("appeals_once_per_item").on(t.userId, t.targetType, t.targetId), index("appeals_state_idx").on(t.state, t.createdAt)],
);
