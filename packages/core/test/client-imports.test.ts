import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * Client components ("use client") ship to every visitor, so they must not pull the full Zod library or the
 * server-only core modules into first-load JS. They import "@trailaroo/core/client" and use "zod/mini".
 */
const WEB = join(import.meta.dirname, "../../../apps/web");
const BANNED = [
  "@trailaroo/core",
  "@trailaroo/core/trail-i18n",
  "@trailaroo/core/trail-text",
  "@trailaroo/core/related",
  "@trailaroo/core/exports",
  "zod",
];

function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    if (e.name === "node_modules" || e.name === ".next" || e.name.startsWith(".")) return [];
    const path = join(dir, e.name);
    return e.isDirectory() ? sources(path) : /\.(ts|tsx)$/.test(e.name) ? [path] : [];
  });
}

/** Module specifiers of value imports (`import type` is erased, so it is allowed). */
function valueImports(code: string): string[] {
  return [...code.matchAll(/^import\s+(type\s+)?[^"';]*?from\s+["']([^"']+)["']|^import\s+["']([^"']+)["']/gm)]
    .filter((m) => !m[1])
    .map((m) => (m[2] ?? m[3]) as string);
}

describe("client components", () => {
  const clients = sources(WEB).filter((f) => /^\s*["']use client["']/.test(readFileSync(f, "utf8")));

  it("finds the client components", () => expect(clients.length).toBeGreaterThan(10));

  it("recognises banned imports", () => {
    expect(valueImports('import { t } from "@trailaroo/core";\nimport type { Trail } from "@trailaroo/core";')).toEqual(["@trailaroo/core"]);
    expect(valueImports('import {\n  a,\n  b,\n} from "zod";')).toEqual(["zod"]);
  });

  for (const file of clients) {
    it(`${file.slice(WEB.length + 1)} imports no full Zod or server-only core module`, () => {
      const bad = valueImports(readFileSync(file, "utf8")).filter((s) => BANNED.includes(s));
      expect(bad).toEqual([]);
    });
  }
});
