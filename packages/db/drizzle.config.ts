import { defineConfig } from "drizzle-kit";

// `pnpm --filter @trailaroo/db generate` writes SQL migrations from src/schema.ts; no database needed.
export default defineConfig({ dialect: "postgresql", schema: "./src/schema.ts", out: "./migrations", casing: "snake_case" });
