import { translator } from "./i18n";
import enAU from "./messages/en-AU.json";
import enAURecord from "./messages/en-AU.record.json";

/**
 * Recording strings. Import only from lazily loaded record code (/record, /activities/[id], the logbook chunk):
 * this catalogue must stay out of every page's first-load JS.
 */
export type RecordMessageKey = keyof typeof enAU | keyof typeof enAURecord;
export const rt = translator({ ...enAU, ...enAURecord });
