import type { SurfaceKind } from "@trailaroo/core";

/** CSS token for each surface class, shared by the map's surface mode and the surface breakdown card. */
export const SURFACE_COLOUR: Record<SurfaceKind, string> = { sealed: "--fam-snow", gravel: "--fam-technical", dirt: "--fam-foot", unknown: "--text-muted" };
