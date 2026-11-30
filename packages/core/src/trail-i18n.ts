import { translator } from "./i18n";
import enAU from "./messages/en-AU.json";
import enAUTrail from "./messages/en-AU.trail.json";

/**
 * Trail-page strings. Import only from server code and lazily loaded chunks:
 * this catalogue must stay out of every page's first-load JS.
 */
export type TrailMessageKey = keyof typeof enAU | keyof typeof enAUTrail;
export const tt = translator({ ...enAU, ...enAUTrail });

type TrailCatalogue = typeof enAUTrail;
/** The "Safety today" strings. The server hands them to the lazy safety panel as a prop (unfilled), so the catalogue stays out of its chunk. */
export type SafetyKey = Extract<keyof TrailCatalogue, `safety.${string}`>;
export type SafetyMessages = Record<SafetyKey, string>;
const pick = (prefix: string) => Object.fromEntries(Object.entries(enAUTrail).filter(([key]) => key.startsWith(prefix)));
export const safetyMessages = (): SafetyMessages => pick("safety.") as SafetyMessages;
/** Explore's closure badges, filter chip and map key. The Explore page hands them to its lazy closures code as a prop, the same way. */
export type ClosuresKey = Extract<keyof TrailCatalogue, `closures.${string}`>;
export type ClosuresMessages = Record<ClosuresKey, string>;
export const closuresMessages = (): ClosuresMessages => pick("closures.") as ClosuresMessages;
