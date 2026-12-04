import { translator } from "./i18n";
import enAUCommunity from "./messages/en-AU.community.json";
import enAU from "./messages/en-AU.json";

/**
 * Sign-in, You and community strings. Import only from lazily loaded chunks and pages that aren't
 * Explore or a trail page: this catalogue must stay out of their first-load JS.
 */
export type CommunityMessageKey = keyof typeof enAU | keyof typeof enAUCommunity;
export const ct = translator({ ...enAU, ...enAUCommunity });
