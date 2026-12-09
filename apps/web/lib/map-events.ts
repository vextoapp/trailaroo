import type { ApiCondition } from "@trailaroo/core/api";

/** Explore's list tells the map which trail is hovered or focused. Kept out of trail-map.tsx so the list never imports MapLibre. */
export const HIGHLIGHT_EVENT = "trail-highlight";

export const highlight = (slug: string | null) => window.dispatchEvent(new CustomEvent<string | null>(HIGHLIGHT_EVENT, { detail: slug }));

/** The trail page's Conditions list shares each fresh copy of its reports, so the map marks water points from it too. */
export const CONDITIONS_EVENT = "trail:conditions";

export const shareConditions = (reports: ApiCondition[]) => window.dispatchEvent(new CustomEvent<ApiCondition[]>(CONDITIONS_EVENT, { detail: reports }));
