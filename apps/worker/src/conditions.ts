import { type AlertsFile, alertsFileSchema, type FeedId } from "@trailaroo/core";
import { parseEsa } from "./feeds/esa";
import { parseNpws } from "./feeds/npws";
import { parseRfs } from "./feeds/rfs";
import type { Publisher } from "./publish";

export const FEED_URLS: Record<FeedId, string> = {
  rfs: "https://www.rfs.nsw.gov.au/feeds/fdrToban.xml",
  esa: "https://esa.act.gov.au/feeds/firedangerrating.xml",
  npws: "https://api-prd.nswparks.cloud/api/v1/AlertsClosures/alerts/AD1E62CD-1182-456A-9397-EB08FF3EC793",
};
/** The NPWS file is 12 MB, so it gets longer. */
const TIMEOUT_MS: Record<FeedId, number> = { rfs: 20_000, esa: 20_000, npws: 60_000 };

export type RunDeps = {
  fetchFeed: (url: string, opts: { timeoutMs: number }) => Promise<{ text: string; lastModified: string | null }>;
  publisher: Publisher;
  now: () => Date;
  report: (feed: FeedId, err: Error) => void;
  /** An NPWS alert type we don't know (shown as a notice). Defaults to a console warning. */
  onUnknownType?: (message: string) => void;
};

type Feed = AlertsFile["feeds"][FeedId];
type Fetched = { fire?: AlertsFile["fire"]; parkAlerts?: AlertsFile["parkAlerts"]; issuedAt?: string };
const FEEDS: FeedId[] = ["rfs", "esa", "npws"];

const shortError = (err: unknown) => (err instanceof Error ? err.message : String(err)).replace(/\s+/g, " ").slice(0, 200);

/** Each feed's slice is checked against the file's schema here, so a parser bug fails that feed alone, not the run. */
async function collect(id: FeedId, deps: RunDeps): Promise<Fetched> {
  const { text, lastModified } = await deps.fetchFeed(FEED_URLS[id], { timeoutMs: TIMEOUT_MS[id] });
  if (id === "npws") return { parkAlerts: alertsFileSchema.shape.parkAlerts.parse(parseNpws(JSON.parse(text), undefined, deps.onUnknownType)) };
  const { issuedAt, fire } = id === "rfs" ? parseRfs(text, lastModified) : parseEsa(text, deps.now());
  return { issuedAt, fire: alertsFileSchema.shape.fire.parse(fire) };
}

/**
 * One run: fetch the three feeds in parallel, keep the last good copy of any that fail, and write the file.
 * A feed's latest good fetch is the truth: a failed one keeps its old data, its `lastGoodAt`, and says why it failed.
 * Throws if the previous file can't be read or the result can't be written (the caller exits non-zero).
 */
export async function runConditions(deps: RunDeps): Promise<{ file: AlertsFile; failed: FeedId[] }> {
  const now = deps.now().toISOString();
  const [previous, settled] = await Promise.all([
    deps.publisher.read(),
    Promise.allSettled(FEEDS.map((id) => collect(id, deps))),
  ]);

  const feeds = {} as Record<FeedId, Feed>;
  const failed: FeedId[] = [];
  const got: Partial<Record<FeedId, Fetched>> = {};
  FEEDS.forEach((id, i) => {
    const result = settled[i];
    const before = previous?.feeds[id];
    if (result?.status === "fulfilled") {
      got[id] = result.value;
      feeds[id] = { ok: true, checkedAt: now, lastGoodAt: now, ...(result.value.issuedAt ? { issuedAt: result.value.issuedAt } : {}) };
      return;
    }
    failed.push(id);
    const reason = result?.status === "rejected" ? result.reason : new Error("no result");
    deps.report(id, reason instanceof Error ? reason : new Error(String(reason)));
    feeds[id] = {
      ok: false,
      checkedAt: now,
      ...(before?.lastGoodAt ? { lastGoodAt: before.lastGoodAt } : {}),
      ...(before?.issuedAt ? { issuedAt: before.issuedAt } : {}),
      error: shortError(reason),
    };
  });

  const keptFire = (source: "rfs" | "esa") => got[source]?.fire ?? previous?.fire.filter((f) => f.source === source) ?? [];
  const file: AlertsFile = {
    version: 1,
    generatedAt: now,
    feeds,
    fire: [...keptFire("rfs"), ...keptFire("esa")],
    parkAlerts: got.npws?.parkAlerts ?? previous?.parkAlerts ?? [],
  };
  const checked = alertsFileSchema.safeParse(file);
  if (!checked.success) throw new Error(`our own alerts file failed its schema: ${shortError(checked.error)}`);
  await deps.publisher.write(checked.data);
  return { file: checked.data, failed };
}
