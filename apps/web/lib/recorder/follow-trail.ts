import { type FollowTrail, followTrailOf } from "@trailaroo/core/navigation";
import { type KeptTrail, keptTrail, trailSchema } from "./kept-trails";

/** The longest the trail is waited for. */
const LIMIT_MS = 10_000;
/** How long the phone's database has before the network is asked too. */
const PHONE_FIRST_MS = 1000;

/** The trail as its download has it, also from before it was renamed. */
async function downloadedTrail(slug: string): Promise<KeptTrail | undefined> {
  try {
    const { openDownloads, osmIdOf, readDownload } = await import("../downloads/db"); // Dexie, so only when it's needed
    const db = openDownloads();
    try {
      const trail = (await readDownload(db, osmIdOf(slug)))?.active?.trail;
      return trail && { ...trail, slug };
    } finally {
      db.close();
    }
  } catch {
    return undefined; // no such trail, the phone's storage is blocked, or the code can't load
  }
}

async function servedTrail(slug: string, signal: AbortSignal): Promise<KeptTrail | undefined> {
  try {
    const res = await fetch(`/v1/trails/${encodeURIComponent(slug)}`, { signal });
    return trailSchema.safeParse(res.ok ? await res.json() : undefined).data;
  } catch {
    return undefined; // no signal, or it was given up on
  }
}

/** The download if it answers within a second, else whichever of it and our own API has the trail first. */
const downloadedOrServed = (slug: string) =>
  new Promise<KeptTrail | undefined>((done) => {
    const request = new AbortController();
    let waiting = 2;
    let asked = false;
    const finish = (trail?: KeptTrail) => {
      clearTimeout(turn);
      clearTimeout(limit);
      request.abort();
      done(trail);
    };
    const answer = (trail?: KeptTrail) => {
      waiting--;
      if (trail || waiting === 0) finish(trail);
    };
    const ask = () => {
      if (asked) return;
      asked = true;
      void servedTrail(slug, request.signal).then(answer);
    };
    const turn = setTimeout(ask, PHONE_FIRST_MS);
    const limit = setTimeout(() => finish(), LIMIT_MS);
    void downloadedTrail(slug).then((trail) => {
      if (!trail) ask();
      answer(trail);
    });
  });

/**
 * The trail to follow: one "Start this trail" left on this phone, else its download (so either works without signal),
 * else from our own API. Undefined when it can't be loaded or isn't there.
 */
export async function loadFollowTrail(slug: string): Promise<FollowTrail | undefined> {
  const trail = keptTrail(slug) ?? (await downloadedOrServed(slug));
  return trail && followTrailOf(trail);
}
