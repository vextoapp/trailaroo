/**
 * The core modules that never import full Zod. Client components import from here, not from "@trailaroo/core",
 * so the full schema library stays out of first-load JS. zod/mini is allowed but not free: about 23 kB gzip here.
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
export * from "./regions";
export * from "./search";
export * from "./steepness";
