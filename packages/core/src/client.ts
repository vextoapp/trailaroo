/**
 * The core modules that never import full Zod. Client components import from here, not from "@trailaroo/core",
 * so the full schema library stays out of first-load JS. zod/mini is allowed but not free: about 23 kB gzip here.
 * "sideEffects": false in package.json lets the bundler drop modules a page doesn't use, so pages that don't parse
 * Explore links (home) skip zod/mini. Keep core modules free of top-level side effects.
 * Do not add a module that imports "zod" (even indirectly).
 * Not alerts: lazy chunks import "@trailaroo/core/alerts" directly. Re-exported here, its code joined first-load JS
 * as soon as one lazy chunk used it.
 */
export * from "./config";
export * from "./difficulty";
export * from "./elevation";
export * from "./explore";
export * from "./fire-districts";
export * from "./format";
export * from "./geo";
export * from "./i18n";
export * from "./place-kinds";
export * from "./ratings";
export * from "./regions";
export * from "./search";
export * from "./steepness";
