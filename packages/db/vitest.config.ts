import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    // In CI every test file shares one Postgres (TEST_DATABASE_URL) and migrates it in beforeAll. Run in parallel,
    // two migrations raced on the same catalog ("__drizzle_migrations_id_seq already exists"), so files run one at a time.
    fileParallelism: false,
  },
});
