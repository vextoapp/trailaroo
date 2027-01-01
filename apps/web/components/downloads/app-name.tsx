import { APP_NAME } from "@trailaroo/core/client";

/** Words with the app's name in them, which a browser's own translation then leaves as it is. */
export function WithAppName({ words }: { words: string }) {
  const [before, after] = words.split(APP_NAME);
  return <span>{before}{after !== undefined && <span translate="no">{APP_NAME}</span>}{after}</span>;
}
