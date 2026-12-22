import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * Client code ships to every visitor, so it must not pull the full Zod library or the server-only core modules
 * into first-load JS. It imports "@trailaroo/core/client" and uses "zod/mini". The check starts at each "use client"
 * file and follows its static imports (relative and "@/"), because the helpers it imports have no directive.
 * `import type` is erased and dynamic `import()` is lazy, so both are allowed.
 */
const WEB = join(import.meta.dirname, "../../../apps/web");
const CORE_SRC = join(import.meta.dirname, "../src");
const SERVER_ONLY = ["@trailaroo/core", "@trailaroo/core/trail-i18n", "@trailaroo/core/trail-text", "@trailaroo/core/related", "@trailaroo/core/exports", "@trailaroo/core/weather", "@trailaroo/core/weather-cache", "@trailaroo/core/conditions", "@trailaroo/core/recording-schemas"];
/** Full Zod and every subpath of it; only zod/mini is cheap enough for client code. */
const isFullZod = (spec: string) => spec === "zod" || (spec.startsWith("zod/") && spec !== "zod/mini");
const isBanned = (spec: string) => SERVER_ONLY.includes(spec) || isFullZod(spec);
/** Non-code files that relative imports may point at, which the walk does not read. */
const ASSETS = /\.(json|css|png|jpe?g|svg|webp|ico)$/;

/**
 * Client components that are only ever loaded lazily (next/dynamic or `import()`), so they never reach first-load JS
 * and may use server-only modules. The weather panel needs the trail-page catalogue and the forecast schema; the safety
 * panel needs none, but must stay out of first-load JS all the same.
 * The "client code" tests check that nothing imports these statically.
 */
const LAZY_ONLY = ["components/trail/weather-panel.tsx", "components/trail/safety-panel.tsx"];

type Files = Map<string, string>;

/** Module specifiers of static value imports and re-exports. */
function staticImports(code: string): string[] {
  return [...code.matchAll(/^(?:import|export)\s+(type\s+)?[^"';]*?from\s+["']([^"']+)["']|^import\s+["']([^"']+)["']/gm)]
    .filter((m) => !m[1])
    .map((m) => (m[2] ?? m[3]) as string);
}

/** Path of a relative (or "@/", when `alias` is given) specifier, or undefined for a package. */
function resolveSpecifier(from: string, spec: string, files: Files, alias?: string): string | undefined {
  const base = spec.startsWith("@/") && alias ? join(alias, spec.slice(2)) : spec.startsWith(".") ? resolve(dirname(from), spec) : undefined;
  if (!base) return undefined;
  return [base, ...[".ts", ".tsx"].map((e) => base + e), ...[".ts", ".tsx"].map((e) => join(base, `index${e}`))].find((p) => files.has(p));
}

/**
 * Every banned import found in the files reachable from `entries`, as "file: specifier", plus every relative or "@/"
 * import that could not be resolved ("unresolved file: specifier"), so a typo cannot hide a subtree from the check.
 */
function problems(entries: string[], files: Files, banned: (spec: string) => boolean, alias?: string): string[] {
  const seen = new Set<string>();
  const found: string[] = [];
  const visit = (file: string) => {
    if (seen.has(file)) return;
    seen.add(file);
    for (const spec of staticImports(files.get(file) ?? "")) {
      if (banned(spec)) found.push(`${file}: ${spec}`);
      const local = spec.startsWith(".") || spec.startsWith("@/");
      const next = resolveSpecifier(file, spec, files, alias);
      if (next) visit(next);
      else if (local && !ASSETS.test(spec)) found.push(`unresolved ${file}: ${spec}`);
    }
  };
  for (const e of entries) visit(e);
  return found;
}

function load(dir: string, into: Files = new Map()): Files {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    if (e.name === "node_modules" || e.name === ".next" || e.name.startsWith(".")) continue;
    const path = join(dir, e.name);
    if (e.isDirectory()) load(path, into);
    else if (/\.(ts|tsx)$/.test(e.name)) into.set(path, readFileSync(path, "utf8"));
  }
  return into;
}

describe("the import check itself", () => {
  const files: Files = new Map([
    ["/w/a.tsx", '"use client";\nimport { x } from "./lib/b";\nexport * from "./lib/c";'],
    ["/w/lib/b.ts", 'import { z } from "zod";\nimport type { T } from "@trailaroo/core";\nconst lazy = () => import("zod");'],
    ["/w/lib/c.ts", 'export * from "@trailaroo/core";\nimport * as m from "zod/mini";'],
  ]);
  it("follows relative imports and re-exports into files without the directive", () => {
    expect(problems(["/w/a.tsx"], files, isBanned)).toEqual(["/w/lib/b.ts: zod", "/w/lib/c.ts: @trailaroo/core"]);
  });
  it("follows the @/ alias", () => {
    const aliased: Files = new Map([["/w/a.tsx", 'import "@/lib/b";'], ["/w/lib/b.ts", 'import { z } from "zod";']]);
    expect(problems(["/w/a.tsx"], aliased, isBanned, "/w")).toEqual(["/w/lib/b.ts: zod"]);
  });
  it("fails on an import it cannot resolve, but not on assets", () => {
    const dangling: Files = new Map([["/w/a.tsx", 'import "./lib/typo";\nimport d from "./data.json";\nimport "./x.css";']]);
    expect(problems(["/w/a.tsx"], dangling, isBanned)).toEqual(["unresolved /w/a.tsx: ./lib/typo"]);
  });
  it("bans every full-Zod subpath but not zod/mini", () => {
    for (const spec of ["zod", "zod/v4", "zod/v4/core", "zod/locales"]) expect(isBanned(spec)).toBe(true);
    expect(isBanned("zod/mini")).toBe(false);
  });
  it("finds full Zod planted in a client.ts-style re-export chain", () => {
    const chain: Files = new Map([
      ["/c/client.ts", 'export * from "./a";'],
      ["/c/a.ts", 'export * from "./b";'],
      ["/c/b.ts", 'import { z } from "zod";'],
    ]);
    expect(problems(["/c/client.ts"], chain, isFullZod)).toEqual(["/c/b.ts: zod"]);
  });
  it("ignores type imports, dynamic imports and zod/mini", () => {
    expect(problems(["/w/lib/b.ts"], new Map([["/w/lib/b.ts", files.get("/w/lib/b.ts")?.replace('import { z } from "zod";\n', "") ?? ""]]), isBanned)).toEqual([]);
  });
});

describe("client code", () => {
  const web = load(WEB);
  const clients = [...web].filter(([, code]) => /^\s*["']use client["']/.test(code)).map(([f]) => f);
  it("finds the client components", () => expect(clients.length).toBeGreaterThan(10));
  const lazyOnly = LAZY_ONLY.map((f) => join(WEB, f));
  for (const file of clients.filter((f) => !lazyOnly.includes(f))) {
    it(`${file.slice(WEB.length + 1)} reaches no full Zod or server-only core module`, () => {
      expect(problems([file], web, isBanned, WEB)).toEqual([]);
    });
  }
  for (const lazy of lazyOnly) {
    const name = lazy.slice(WEB.length + 1);
    it(`${name} is a client component`, () => expect(clients).toContain(lazy));
    it(`${name} is never imported statically, only with import() or next/dynamic`, () => {
      const importers = [...web.keys()].filter((f) => staticImports(web.get(f) ?? "").some((s) => resolveSpecifier(f, s, web, WEB) === lazy));
      expect(importers).toEqual([]);
    });
  }
  it("reaches the helper modules the components import", () => {
    const reached = new Set<string>();
    const walk = (f: string) => {
      if (reached.has(f)) return;
      reached.add(f);
      for (const s of staticImports(web.get(f) ?? "")) {
        const n = resolveSpecifier(f, s, web, WEB);
        if (n) walk(n);
      }
    };
    for (const c of clients) walk(c);
    expect(reached.has(join(WEB, "lib/recent.ts"))).toBe(true);
  });
});

describe("@trailaroo/core/client", () => {
  it("and every module it re-exports never import full Zod", () => {
    const core = load(CORE_SRC);
    expect(existsSync(join(CORE_SRC, "client.ts"))).toBe(true);
    expect(problems([join(CORE_SRC, "client.ts")], core, isFullZod)).toEqual([]);
  });
  it("recording.ts, record-i18n.ts and navigation.ts reach no full Zod, so the browser recorder can import them", () => {
    const core = load(CORE_SRC);
    for (const f of ["recording.ts", "record-i18n.ts", "navigation.ts"]) {
      expect(existsSync(join(CORE_SRC, f))).toBe(true);
      expect(problems([join(CORE_SRC, f)], core, isFullZod)).toEqual([]);
    }
  });
});
