import { APP_NAME } from "@trailaroo/core";

export const USER_AGENT = `${APP_NAME}Conditions/0.1 (+https://github.com/vextoapp/trailaroo)`;

/**
 * One GET of an official feed. Throws on a non-2xx (`HTTP 503`) and on a timeout. The Content-Type isn't checked
 * (feeds mislabel it); each parser rejects a body that isn't its feed, an HTML page included.
 */
export async function fetchFeed(url: string, opts: { timeoutMs: number }): Promise<{ text: string; lastModified: string | null }> {
  const res = await fetch(url, {
    headers: { "User-Agent": USER_AGENT, "Accept-Encoding": "gzip" },
    signal: AbortSignal.timeout(opts.timeoutMs),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return { text: await res.text(), lastModified: res.headers.get("last-modified") };
}
