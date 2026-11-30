/**
 * The core modules that never import Zod. Client components import from here, not from "@trailaroo/core",
 * so the schema library stays out of first-load JS. Do not add a module that imports "zod" (even indirectly).
 */
export * from "./config";
export * from "./difficulty";
export * from "./elevation";
export * from "./explore";
export * from "./format";
export * from "./geo";
export * from "./i18n";
export * from "./regions";
export * from "./search";
export * from "./steepness";
