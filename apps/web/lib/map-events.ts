/** Explore's list tells the map which trail is hovered or focused. Kept out of trail-map.tsx so the list never imports MapLibre. */
export const HIGHLIGHT_EVENT = "trail-highlight";

export const highlight = (slug: string | null) => window.dispatchEvent(new CustomEvent<string | null>(HIGHLIGHT_EVENT, { detail: slug }));
