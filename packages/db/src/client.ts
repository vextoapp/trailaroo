import { mkdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { PGlite } from "@electric-sql/pglite";
import { postgis } from "@electric-sql/pglite-postgis";
import type { Logger } from "drizzle-orm";
import type { PgDatabase, PgQueryResultHKT } from "drizzle-orm/pg-core";
import { drizzle as drizzlePglite } from "drizzle-orm/pglite";
import { migrate as migratePglite } from "drizzle-orm/pglite/migrator";
import { drizzle as drizzlePostgres } from "drizzle-orm/postgres-js";
import { migrate as migratePostgres } from "drizzle-orm/postgres-js/migrator";
import postgres from "postgres";
import * as schema from "./schema";

export type Schema = typeof schema;
export type Db = PgDatabase<PgQueryResultHKT, Schema>;
export type Database = { db: Db; migrate: () => Promise<void>; close: () => Promise<void> };

const migrationsFolder = fileURLToPath(new URL("../migrations", import.meta.url));

/**
 * Opens the database named by `url`:
 * - `postgres://…` — real Postgres + PostGIS (CI, Railway).
 * - `pglite://memory` or `pglite://<folder>` — Postgres compiled to WebAssembly with PostGIS, in this process.
 *   Local dev and unit tests use it, so a fresh clone needs no Docker or Postgres install.
 * `logger` sees every query and its parameters (tests use it to refuse what real Postgres would).
 */
export async function openDatabase(url: string, o: { logger?: Logger } = {}): Promise<Database> {
  if (url.startsWith("pglite://")) {
    const where = url.slice("pglite://".length);
    if (where !== "memory") mkdirSync(where, { recursive: true });
    const client = await PGlite.create(where === "memory" ? undefined : where, { extensions: { postgis } });
    const db = drizzlePglite({ client, schema, casing: "snake_case", logger: o.logger });
    return {
      db: db as unknown as Db,
      migrate: () => migratePglite(db, { migrationsFolder }),
      close: () => client.close(),
    };
  }
  if (!/^postgres(ql)?:\/\//.test(url)) throw new Error("DATABASE_URL must start with postgres:// or pglite://");
  const client = postgres(url, { max: 10, onnotice: () => {} });
  const db = drizzlePostgres({ client, schema, casing: "snake_case", logger: o.logger });
  return {
    db: db as unknown as Db,
    migrate: () => migratePostgres(db, { migrationsFolder }),
    close: () => client.end(),
  };
}
