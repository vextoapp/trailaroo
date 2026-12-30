// Keeps downloads right after they've finished: finds missing pieces and fetches them again, refreshes old details,
// offers and fetches a newer map, and follows trails that are renamed or removed. Never deletes a download. Load only
// from lazy chunks, like the downloader it works through.
import * as z from "zod/mini";
import { type Download, osmIdOf } from "./db";
import { type createDownloads, FILES, downloads as phoneDownloads, webLocks } from "./downloader";
import { autoOn, savesData } from "./index-store";
import { hostedMap, type MapSource } from "./map-source";
import { DIRECT } from "./page-pack";
import { limited } from "./requests";

type Deps = { downloads: ReturnType<typeof createDownloads>; map: MapSource; locks: typeof webLocks; now: () => number };

/** Not the downloader's own lock, which each download takes for itself while this one is held. */
const REFRESH_LOCK = "trailaroo-downloads-refresh";
const DAY_MS = 24 * 60 * 60 * 1000;
/** A list shorter than this isn't believed about a trail it doesn't have. There were 375 trails in December 2026. */
const MIN_TRAILS = 200;

/** `/trails.geojson`, as far as this needs it. */
const listSchema = z.object({ type: z.literal("FeatureCollection"), features: z.array(z.object({ properties: z.object({ slug: z.string() }) })) });

/** One request, with a time limit. */
const ask = <T>(fn: (signal: AbortSignal) => Promise<T>) => {
  const { signal } = new AbortController();
  return limited(signal, (own = signal) => fn(own));
};
const logged = (error: unknown) => console.error("downloads", error);
/** Nobody waits on this work to go on, so a phone whose storage fails is only logged: the next look starts again. */
const quietly = (fn: () => Promise<void>): Promise<void> => fn().catch(logged);

/** The address of every trail there is now, or undefined if the answer can't be relied on. */
async function listedNow(now: number): Promise<string[] | undefined> {
  try {
    return await ask(async (signal) => {
      // The service worker answers for the plain address, from the day the app was installed. DIRECT: it keeps no copy.
      const res = await fetch(`/trails.geojson?at=${now}`, { headers: DIRECT, cache: "no-store", signal });
      if (!res.ok) throw new Error(`HTTP ${res.status} for the trail list`);
      const { features } = listSchema.parse(await res.json());
      if (features.length < MIN_TRAILS) throw new Error(`only ${features.length} trails in the list`);
      return features.map(({ properties }) => properties.slug);
    });
  } catch (error) {
    logged(error);
  }
}

export function createUpkeep({ downloads = phoneDownloads, map = hostedMap, locks = webLocks, now = Date.now }: Partial<Deps> = {}) {
  /** A trail's page or details weren't found at `slug`: moves its download if it was renamed, or marks it unlisted. */
  async function settle(slug: string): Promise<{ movedTo: string } | "unlisted" | "unknown"> {
    const osmId = osmIdOf(slug);
    const find = async () => (await downloads.read()).find((d) => d.osmId === osmId);
    const row = await find();
    const listed = row && (await listedNow(now()));
    if (!listed) return "unknown";
    const movedTo = listed.find((s) => osmIdOf(s) === osmId);
    if (!movedTo) {
      // Nothing more can be fetched for it, so an update that stopped is over. One that's whole is still put in place.
      const found = ({ active, pending }: Download) => ({ unlisted: true, newerMap: undefined, ...(!pending?.html && { pending: undefined, stop: active ? undefined : ("failed" as const) }) });
      return (await downloads.mark(row, found)) ? "unlisted" : "unknown";
    }
    if (movedTo === slug) return "unknown"; // it's still there, so "not found" meant something else
    if (row.slug !== movedTo) await downloads.run({ ...row, slug: movedTo }, { map: false, when: (d) => d.slug !== movedTo });
    return (await find())?.slug === movedTo ? { movedTo } : "unknown";
  }

  /** Fetches a new copy, and settles where the trail went if it isn't found. Returns false if it had to stop. */
  async function renew(d: Download, how: Parameters<typeof downloads.run>[1]): Promise<boolean> {
    const ended = await downloads.run(d, how);
    if (ended === "not-listed") await settle(d.slug);
    return ended !== "stopped";
  }

  /**
   * Old enough for new details, or from a day that hasn't come yet: the phone's clock was wrong. A broken copy is
   * `check`'s to repair, and an unlisted one has nothing newer.
   */
  const isOld = ({ active, broken, unlisted }: Download) => active !== undefined && !broken && !unlisted && Math.abs(now() - active.at) > DAY_MS;

  async function offerNewerMaps(): Promise<void> {
    const versions = { basemap: "", terrain: "" };
    for (const file of FILES) versions[file] = await ask((signal) => map.version(file, signal));
    for (const d of await downloads.read()) {
      const { active } = d;
      if (!active || d.unlisted) continue;
      const newerMap = FILES.some((file) => active[file] !== versions[file]) || undefined;
      if (newerMap !== d.newerMap) await downloads.mark(d, () => ({ newerMap }));
    }
  }

  const upkeep = {
    /** Looks whether every piece is still there. What's missing is fetched again, with signal, automatic downloads on and no Data Saver. */
    check: (osmId?: number): Promise<void> => quietly(async () => {
      const toRepair: Download[] = [];
      try {
        const rows = (await downloads.read()).filter((d) => d.active && (osmId === undefined || d.osmId === osmId));
        for (const { d, isBroken } of rows.length > 0 ? await downloads.inspect(rows) : []) {
          const broken = isBroken(d);
          if (broken !== (d.broken === true) && !(await downloads.mark(d, (row) => ({ broken: isBroken(row) || undefined })))) continue;
          // One already tried without room waits to be asked, like any other download.
          if (broken && !d.unlisted && !(d.broken && d.stop === "no-room")) toRepair.push(d);
        }
        await downloads.tell(); // the list may be from before the phone was emptied, or from a look that failed
      } catch (error) {
        await downloads.doubt();
        throw error;
      }
      if (!navigator.onLine || !autoOn() || savesData()) return;
      for (const d of toRepair) await renew(d, { map: false, when: (row) => row.broken === true });
    }),
    /** Fetches new details for copies over a day old, without a word, and finds out whether there's a newer map. */
    refresh: (): Promise<void> =>
      // One tab at a time, so the next finds nothing left to do.
      quietly(() => locks.request(REFRESH_LOCK, async () => {
        const old = navigator.onLine ? (await downloads.read()).filter(isOld) : [];
        if (old.length === 0) return;
        await offerNewerMaps().catch(logged);
        // Without an answer for one there'll be none for the rest, and a download the person asks for waits meanwhile.
        // In a new order each time, so one that always fails doesn't keep the same others waiting for ever.
        const shuffled = old.map((d) => ({ d, place: Math.random() })).sort((a, b) => a.place - b.place);
        for (const { d } of shuffled) if (!(await renew(d, { map: false, when: isOld }))) return;
      })),
    /** Fetches the newer map for one download, or for all that have one waiting. */
    updateMap: (osmId?: number): Promise<void> => quietly(async () => {
      const waiting = (d: Download) => (osmId === undefined || d.osmId === osmId) && (d.newerMap === true || (osmId !== undefined && d.pending !== undefined));
      for (const d of await downloads.read()) if (d.active && !d.unlisted && waiting(d)) await renew(d, { map: true, when: waiting });
    }),
    /** For a downloaded trail whose page isn't found. `unknown`: nothing was learnt, and nothing changed. */
    settleMissing: (slug: string) =>
      settle(slug).catch((error) => {
        logged(error);
        return "unknown" as const;
      }),
    /** What the app does for its downloads when it opens, comes back to the front or has signal again (keep-downloads.ts). */
    async keepUp(): Promise<void> {
      await quietly(() => downloads.clearMarked());
      await upkeep.check();
      await quietly(async () => {
        for (const slug of await downloads.resume()) await settle(slug);
      });
      await upkeep.refresh();
    },
  };
  return upkeep;
}

export const { check, refresh, updateMap, settleMissing, keepUp } = createUpkeep();
