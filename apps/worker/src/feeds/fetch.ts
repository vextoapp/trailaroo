import { APP_NAME } from "@trailaroo/core";

export const USER_AGENT = `${APP_NAME}Conditions/0.1 (+https://github.com/vextoapp/trailaroo)`;

/** One GET of an official feed. Throws on a non-2xx (`HTTP 503`), on an HTML page, and on a timeout. */
export async function fetchFeed(url: string, opts: { timeoutMs: number }): Promise<{ text: string; lastModified: string | null }> {
  const res = await fetch(url, {
    headers: { "User-Agent": USER_AGENT, "Accept-Encoding": "gzip" },
    signal: AbortSignal.timeout(opts.timeoutMs),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  if ((res.headers.get("content-type") ?? "").toLowerCase().includes("text/html")) throw new Error("got an HTML page, not the feed");
  return { text: await res.text(), lastModified: res.headers.get("last-modified") };
}
