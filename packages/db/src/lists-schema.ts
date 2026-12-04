// Saved trails: Favourites and people's own lists (SPEC > Feature inventory > Saved and lists).

import { sql } from "drizzle-orm";
import { index, integer, pgTable, primaryKey, text, timestamp, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { user } from "./auth-schema";
import { trails } from "./schema";

const at = (name: string) => timestamp(name, { withTimezone: true });

export const LIST_VISIBILITY = ["private", "link", "public"] as const;
export type ListVisibility = (typeof LIST_VISIBILITY)[number];

export const lists = pgTable(
  "lists",
  {
    id: uuid("id").primaryKey(),
    ownerId: text("owner_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    description: text("description"),
    visibility: text("visibility", { enum: LIST_VISIBILITY }).notNull().default("private"),
    /** Secret part of a "shared by link" URL; a new one is made each time a list becomes link-shared. */
    linkToken: text("link_token"),
    /** "favourites" for each person's built-in list (can't be renamed or deleted); null for lists they make. */
    system: text("system", { enum: ["favourites"] }),
    createdAt: at("created_at").notNull().defaultNow(),
    updatedAt: at("updated_at").notNull().defaultNow(),
    deletedAt: at("deleted_at"),
  },
  (t) => [index("lists_owner_idx").on(t.ownerId), uniqueIndex("lists_one_favourites").on(t.ownerId).where(sql`${t.system} = 'favourites' and ${t.deletedAt} is null`)],
);

export const listItems = pgTable(
  "list_items",
  {
    listId: uuid("list_id")
      .notNull()
      .references(() => lists.id, { onDelete: "cascade" }),
    trailId: uuid("trail_id")
      .notNull()
      .references(() => trails.id),
    position: integer("position").notNull().default(0),
    note: text("note"),
    createdAt: at("created_at").notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.listId, t.trailId] })],
);
