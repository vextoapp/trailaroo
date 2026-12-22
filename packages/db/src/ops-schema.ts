// Safe writing: idempotency keys, rate-limit events, AI spend and reputation (SPEC > Community, moderation).
import { index, integer, jsonb, pgTable, primaryKey, real, text, timestamp, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { user } from "./auth-schema";

const at = (name: string) => timestamp(name, { withTimezone: true });

/** One row per write the API accepted, so a repeat with the same key gets the same answer (kept 7 days). */
export const idempotencyKeys = pgTable(
  "idempotency_keys",
  {
    key: uuid("key").notNull(),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    method: text("method").notNull(),
    path: text("path").notNull(),
    status: integer("status").notNull(),
    body: jsonb("body").$type<unknown>(),
    createdAt: at("created_at").notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.userId, t.key] }), index("idempotency_keys_created_at_idx").on(t.createdAt)],
);

/** Writes per person and kind, for hourly rate limits. Pruned with the idempotency keys. */
export const rateEvents = pgTable(
  "rate_events",
  {
    id: uuid("id").primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    kind: text("kind", { enum: ["review", "photo", "report", "list", "edit", "condition", "vote", "activity"] }).notNull(),
    createdAt: at("created_at").notNull().defaultNow(),
  },
  (t) => [index("rate_events_user_kind_idx").on(t.userId, t.kind, t.createdAt)],
);

/** AI spend per calendar month (UTC), checked against AI_MONTHLY_CAP_USD before every call. */
export const aiUsage = pgTable("ai_usage", {
  month: text("month").primaryKey(), // "2026-12"
  usd: real("usd").notNull().default(0),
  calls: integer("calls").notNull().default(0),
  updatedAt: at("updated_at").notNull().defaultNow(),
});

/** What earns or costs trust: an approved contribution (+1) or an upheld report against the person. */
export const reputationEvents = pgTable(
  "reputation_events",
  {
    id: uuid("id").primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    kind: text("kind", { enum: ["approved", "upheld_report"] }).notNull(),
    /** What it was about, for the audit trail: e.g. { type: "review", id }. */
    ref: jsonb("ref").$type<{ type: string; id: string }>().notNull(),
    createdAt: at("created_at").notNull().defaultNow(),
  },
  // One event per person, kind and item: approving or removing the same thing twice counts once.
  (t) => [index("reputation_events_user_idx").on(t.userId), uniqueIndex("reputation_events_once").on(t.userId, t.kind, t.ref)],
);
