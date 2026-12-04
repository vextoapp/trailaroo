// Wording shared by the Save sheet, the Saved tab and list pages.
import type { ApiList } from "@trailaroo/core/api";
import { ct } from "@trailaroo/core/community-i18n";

const VISIBILITY_KEY = { private: "list.private", link: "list.link", public: "list.public" } as const;

/** "1 trail" or "n trails". */
export function trailCount(n: number): string {
  return n === 1 ? ct("save.countOne") : ct("save.count", { count: n });
}

/** Who can see a list: Private, Anyone with the link, or Public. */
export function visibilityLabel(visibility: ApiList["visibility"]): string {
  return ct(VISIBILITY_KEY[visibility]);
}
