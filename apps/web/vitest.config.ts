import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

// Unit tests for the web app's logic (lib/). Browser flows are Playwright's job (e2e/).
export default defineConfig({
  test: { include: ["lib/**/*.test.ts"], environment: "node" },
  resolve: { alias: { "@": fileURLToPath(new URL(".", import.meta.url)) } },
});
