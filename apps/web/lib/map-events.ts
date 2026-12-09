import type { ApiCondition } from "@trailaroo/core/api";

/** Explore's list tells the map which trail is hovered or focused. Kept out of trail-map.tsx so the list never imports MapLibre. */
export const HIGHLIGHT_EVENT = "trail-highlight";

export const highlight = (slug: string | null) => window.dispatchEvent(new CustomEvent<string | null>(HIGHLIGHT_EVENT, { detail: slug }));

/** The trail page's Conditions list shares each fresh copy of its reports, so the map marks water points from it too. */
export const CONDITIONS_EVENT = "trail:conditions";

let lastShared: { slug: string; reports: ApiCondition[] } | undefined;

export const shareConditions = (slug: string, reports: ApiCondition[]) => {
  lastShared = { slug, reports };
  window.dispatchEvent(new CustomEvent<ApiCondition[]>(CONDITIONS_EVENT, { detail: reports }));
};

/** The last copy shared for this trail, for a map that loads after the list did. */
export const sharedConditions = (slug: string) => (lastShared?.slug === slug ? lastShared.reports : undefined);

/** The list is gone (the page left): a later visit starts from that page's own, fresher copy. */
export const forgetConditions = () => {
  lastShared = undefined;
};
