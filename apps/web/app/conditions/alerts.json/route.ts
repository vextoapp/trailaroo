import { APP_NAME } from "@trailaroo/core";
import { type AlertsFile, alertsFileSchema } from "@trailaroo/core/alerts";
import { SITE_URL } from "@/lib/site";

// Answered per request from the in-memory copy below, so never prerendered.
export const dynamic = "force-dynamic";

// `||`, not `??`: an empty ALERTS_URL (as copied from .env.example) means the default, not a fetch of "".
const ALERTS_URL = process.env.ALERTS_URL || "https://tiles.trailaroo.com/conditions/alerts.json";
const FRESH_MS = 60_000;

/** One copy per server process: the last file that read correctly, and when we fetched it. */
let last: { file: AlertsFile; at: number } | undefined;
/** The upstream fetch in flight, shared by every request that arrives meanwhile. */
let refreshing: Promise<void> | undefined;

async function fetchFile(): Promise<AlertsFile> {
  const response = await fetch(ALERTS_URL, { signal: AbortSignal.timeout(8000), headers: { "User-Agent": `${APP_NAME} (+${SITE_URL})` }, cache: "no-store" });
  if (!response.ok) throw new Error(`alerts answered ${response.status}`);
  return alertsFileSchema.parse(await response.json());
}

async function refresh(): Promise<void> {
  const before = last;
  try {
    last = { file: await fetchFile(), at: Date.now() };
  } catch (error) {
    console.error(`alerts: ${error instanceof Error ? error.message : String(error)}`);
    // Keep the old copy and try upstream again in a minute, not on every request. Only the copy we started from:
    // a failure never overwrites a newer copy.
    if (last && last === before) last = { ...last, at: Date.now() };
  }
}

/**
 * The conditions worker's official alerts file (NSW RFS, ACT ESA, NSW NPWS), same-origin so the service worker can keep
 * it. When the upstream fails we serve the last good copy at any age (its own times make it read as out of date), or a
 * 503; never a file we made up.
 */
export async function GET() {
  if (!last || Date.now() - last.at >= FRESH_MS) {
    refreshing ??= refresh().finally(() => {
      refreshing = undefined;
    });
    await refreshing;
  }
  if (!last) return Response.json({ error: "unavailable" }, { status: 503, headers: { "Cache-Control": "no-store" } });
  return Response.json(last.file, { headers: { "Cache-Control": "public, max-age=60" } });
}
