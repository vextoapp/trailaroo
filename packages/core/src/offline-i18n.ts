import { translator } from "./i18n";
import enAU from "./messages/en-AU.json";
import enAUOffline from "./messages/en-AU.offline.json";

/** Download and offline strings. Import only from lazily loaded chunks: this catalogue must stay out of every page's first-load JS. */
export type OfflineMessageKey = keyof typeof enAU | keyof typeof enAUOffline;
export const ot = translator({ ...enAU, ...enAUOffline });
