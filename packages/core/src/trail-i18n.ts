import { translator } from "./i18n";
import enAU from "./messages/en-AU.json";
import enAUTrail from "./messages/en-AU.trail.json";

/**
 * Trail-page strings. Import only from server code and lazily loaded chunks:
 * this catalogue must stay out of every page's first-load JS.
 */
export type TrailMessageKey = keyof typeof enAU | keyof typeof enAUTrail;
export const tt = translator({ ...enAU, ...enAUTrail });
