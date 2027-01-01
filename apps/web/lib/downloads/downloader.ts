// Downloads a trail to the phone: its map, details and page. Carries on after lost signal without fetching anything
// twice, and removes it all again. Load only from lazy chunks: Dexie, pmtiles and zod stay out of first-load JS.
//
// What each download uses is written in its row before it's stored, and only the holder of one lock, shared by every
// tab, stores or clears pieces. So whatever no row names is left over from a run that was cut off, and can go.
import { cellOf } from "@trailaroo/core/geo";
import { CORRIDOR_M, type Tile, tilesAround } from "@trailaroo/core/tile-cover";
import * as z from "zod/mini";
import { trailSchema } from "../recorder/kept-trails";
import { TILES_URL } from "../tiles";
import { clearMark, dropClearMark } from "./clear-mark";
import { type Download, type DownloadsDb, headerKey, isNewer, MAX_ZOOM, type MapFile, openDownloads, osmIdOf, type Pack, type Pending, readDownload, readDownloads, type Stop, tileKey } from "./db";
import { type DownloadState, type Entry, entries, isRunning, publish, setLeftovers, worksOffline } from "./index-store";
import { hostedMap, MapChanged, type MapSource } from "./map-source";
import * as pagePack from "./page-pack";
import { limited, sixAtOnce } from "./requests";

type Deps = {
  db: DownloadsDb;
  map: MapSource;
  pages: Omit<typeof pagePack, "PAGES" | "APP_FILES" | "MAP_ASSETS" | "DIRECT">;
  storage: Pick<StorageManager, "estimate" | "persist">;
  locks: { request<T>(name: string, fn: () => Promise<T>): Promise<T> };
  now: () => number;
};

const LOCK = "trailaroo-downloads";
/** Recording a hike matters more than a map, so a download never starts on the last of the phone's space. */
const ROOM_BYTES = 50_000_000;
/** After this many failures in a row, with signal, it stops and says so. */
const MAX_FAILURES = 3;
const RETRY_MS = 2000;
/** A map file that keeps changing during one run isn't going to settle. */
const MAX_MAP_CHANGES = 3;
/** Waits between tries when the phone can't be read just as a run ends. */
const REREAD_MS = [1000, 2000, 3000];
/** How long a first visit's install is waited for, or a new release's clearing up. */
const INSTALL_MS = 30_000;

export const webLocks: Deps["locks"] = { request: async (name, fn) => await navigator.locks.request(name, fn) };

export const FILES: MapFile[] = ["basemap", "terrain"];
/** The trail as the API serves it; the pack keeps only what following needs. */
const servedSchema = z.extend(trailSchema, { photos: z.optional(z.array(z.object({ file: z.string() }))) });

/** The download was deleted, here or in another tab. */
class Removed extends Error {
  override name = "Removed";
}
/** The run can't go on, and trying again now won't help. */
class Stopped extends Error {
  override name = "Stopped";
  constructor(readonly why: Stop, readonly notListed = false) {
    super(why);
  }
}
/** How a run ended. `not-listed`: the server answered that there's no such trail. `skipped`: there was nothing to do, or it was deleted. */
type Ended = "done" | "not-listed" | "stopped" | "skipped";

/** Dexie may hand the QuotaExceededError over as the inner error of an AbortError. */
const isQuota = (e: unknown) => {
  const err = e as { name?: string; inner?: { name?: string } } | null;
  return err?.name === "QuotaExceededError" || err?.inner?.name === "QuotaExceededError";
};

const pause = (ms: number, signal: AbortSignal) =>
  new Promise<void>((done) => {
    const timer = setTimeout(done, ms);
    signal.addEventListener("abort", () => {
      clearTimeout(timer);
      done();
    });
  });

/** Whether the copy being fetched is for a newer map, not just newer details. */
const isMapUpdate = ({ active, pending }: Download) => pending !== undefined && FILES.some((file) => pending[file] !== active?.[file]);
/** What's left to do for a download, if anything. */
function unfinished(row: Download): { map: boolean } | undefined {
  if (!row.active) return { map: true };
  if (row.pending) return { map: isMapUpdate(row) };
  return row.broken ? { map: false } : undefined;
}

function stateOf({ active, broken, stop, newerMap }: Download, runs: boolean): DownloadState {
  if (!active) return runs ? "downloading" : (stop ?? "waiting");
  if (broken) return runs ? "downloading" : "broken";
  if (runs) return "updating";
  return newerMap ? "newer-map" : "ready";
}

export function entryOf(row: Download, runs: boolean): Entry {
  const { osmId, slug, active, stop, unlisted } = row;
  return { osmId, slug, state: stateOf(row, runs), stopped: active && !runs ? stop : undefined, unlisted, bytes: active?.bytes };
}

const storedKeys = async (db: DownloadsDb, keys: string[]) => new Set(await db.tiles.where("key").anyOf(keys).primaryKeys());

/** Whether every required piece in `pack` is on the phone. Photos aren't required, and the page isn't looked at. */
export async function hasEveryPiece(db: DownloadsDb, pack: Pack, pages: Pick<Deps["pages"], "keptNow"> = pagePack): Promise<boolean> {
  const tiles = await storedKeys(db, pack.tiles);
  const headers = await db.headers.bulkGet(FILES.map((file) => headerKey(pack[file], file)));
  const files = new Set((await pages.keptNow()).urls);
  const required = pack.files.filter((url) => /^\/(_next\/static|map)\//.test(url));
  return pack.tiles.every((key) => tiles.has(key)) && headers.every(Boolean) && required.every((url) => files.has(url));
}

/** One download, told apart from a later one of the same trail. */
type Of = Pick<Download, "osmId" | "addedAt">;
/** `quiet`: only new details for a copy that works, so nothing is said about it. `released`: a release took over during this try. */
type Run = Of & { slug: string; map: boolean; quiet: boolean; before?: Stop; released: boolean; stop: AbortController; percent: number; done: number; fetched: number };

/** Whether a row is still as it was: every new copy has its own time. */
const isSame = (a: Download, b: Download) => a.addedAt === b.addedAt && a.stop === b.stop && a.active?.at === b.active?.at && a.pending?.at === b.pending?.at;

export function createDownloads(deps: Partial<Deps> = {}) {
  const {
    db = openDownloads(),
    map = hostedMap,
    pages = pagePack,
    storage = navigator.storage,
    locks = webLocks,
    now = Date.now,
  } = deps;

  /** Whether this tab has the lock, and its run while there is one. */
  let holding = false;
  let current: Run | undefined;

  /**
   * How downloads ended, or were found to be, that isn't in their rows yet: `is` goes over the row, as long as that's
   * still as it `was`. On a full phone the row may not fit until pieces are cleared, or at all, so everything here goes
   * by `is` meanwhile.
   */
  const unwritten = new Map<number, { was: Download; is: Partial<Download> }>();
  const asIs = (row: Download): Download => {
    const note = unwritten.get(row.osmId);
    return note && isSame(row, note.was) ? { ...row, ...note.is } : row;
  };
  /** Holds `is` for the row, over what's already held for it. */
  const hold = (was: Download, is: Partial<Download>) => {
    const note = unwritten.get(was.osmId);
    unwritten.set(was.osmId, { was, is: note && isSame(was, note.was) ? { ...note.is, ...is } : is });
  };
  /**
   * Downloads whose first row didn't fit, so nothing of them is on the phone: "no room" is only said, in the list, and
   * never written down. `said`: it has been in the list, so once it's gone from there it was deleted, in any tab.
   */
  const unbegun = new Map<number, { slug: string; addedAt: number; after?: number; said: boolean }>();
  /**
   * Whether it was asked for before the account was deleted at `at`, the mark waiting now. One that came `after` a mark
   * goes by that, whatever the clock says. For the rest, a time still to come is from when the phone's clock was ahead,
   * unless it's the one `add` gives.
   */
  const isBefore = ({ addedAt, after }: Pick<Download, "addedAt" | "after">, at: number) =>
    after === undefined ? !(addedAt > at) || addedAt > Math.max(now(), at + 1) : after !== at && after !== clearMark();
  async function readOne(osmId: number): Promise<Download | undefined> {
    const row = await readDownload(db, osmId);
    return row && asIs(row);
  }
  async function readAll(): Promise<{ rows: Download[]; damaged: number }> {
    const { rows, damaged } = await readDownloads(db);
    return { rows: rows.map(asIs), damaged };
  }

  /** The last look at the phone failed, so no copy can be said to work until one succeeds. */
  let unsure = false;
  const inDoubt = (all: Entry[]): Entry[] => all.map((e) => (worksOffline(e) ? { ...e, state: "broken" } : e));

  let told = Promise.resolve(true);
  /** Rewrites the quick index from the database. In order, so an older reading can't replace a newer one. False if it can't be read. */
  function tell(): Promise<boolean> {
    told = told
      .then(async () => {
        const { rows } = await readAll();
        const quiet = current?.quiet ? current : undefined;
        const loud = quiet ? undefined : current;
        // Only the holder knows what's running. Without the lock, what another tab says is running stays so.
        const listed = entries();
        const running = holding ? [loud?.osmId] : listed.filter(isRunning).map((e) => e.osmId);
        const all = rows.map((row) => (row.osmId === quiet?.osmId ? entryOf({ ...row, stop: quiet.before }, false) : entryOf(row, running.includes(row.osmId))));
        for (const [osmId, note] of unbegun) {
          const gone = note.said && !listed.some((e) => e.osmId === osmId);
          if (gone || rows.some((row) => row.osmId === osmId)) unbegun.delete(osmId);
          else all.push({ osmId, slug: note.slug, state: "no-room" });
          note.said = true;
        }
        publish(unsure ? inDoubt(all) : all, loud && { osmId: loud.osmId, percent: loud.percent });
        return true;
      })
      .catch((error) => {
        console.error("downloads", error);
        // The map can't be read either. The entries stay, so the app looks again and puts this right.
        publish(inDoubt(entries()));
        return false;
      });
    return told;
  }

  const locked = <T>(fn: () => Promise<T>): Promise<T | undefined> =>
    locks.request(LOCK, async () => {
      holding = true;
      try {
        return await fn();
      } catch (error) {
        console.error("downloads", error); // the phone's storage failed: the next run starts from what's there
      } finally {
        // Only the holder knows that nothing is running any more, so if the list still says so, it keeps trying to read.
        const over = entries().some(isRunning);
        let known = await tell();
        for (const ms of REREAD_MS) {
          if (known || !over) break;
          await new Promise((done) => setTimeout(done, ms));
          known = await tell();
        }
        holding = false;
      }
    });

  /** Writes something for a download, unless it was deleted (and perhaps added again) meanwhile. */
  const keep = (of: Of, write: (row: Download) => Promise<unknown>) =>
    db.transaction("rw", db.downloads, db.tiles, db.headers, async () => {
      const row = await db.downloads.get(of.osmId);
      if (row?.addedAt !== of.addedAt) throw new Removed();
      await write(row);
    });
  const change = (of: Of, how: (row: Download) => Partial<Download>) => keep(of, (row) => db.downloads.put({ ...asIs(row), ...how(row) }));

  /** Clears every piece that no download uses. Only with the lock. */
  async function sweep(): Promise<void> {
    const { rows, damaged } = await readAll();
    if (damaged) return; // it may be using them
    // A kept page runs the code it came with for as long as it's kept. What a later release stores isn't in these rows,
    // so nothing is cleared here: the mark makes that release's own code do it.
    if (isNewer(db)) return setLeftovers(true);
    const packs = rows.flatMap(({ active, pending }) => [active, pending]).filter((pack) => pack !== undefined);
    const tiles = new Set(packs.flatMap((pack) => pack.tiles));
    const headers = new Set(packs.flatMap((pack) => FILES.map((file) => headerKey(pack[file], file))));
    await db.tiles.bulkDelete((await db.tiles.toCollection().primaryKeys()).filter((key) => !tiles.has(key)));
    await db.headers.bulkDelete((await db.headers.toCollection().primaryKeys()).filter((key) => !headers.has(key)));
    const files = new Set(packs.flatMap((pack) => pack.files));
    const slugs = new Set(rows.filter(({ active }) => active).map(({ slug }) => slug));
    const kept = await pages.keptNow();
    await pages.dropFiles({ slugs: kept.slugs.filter((slug) => !slugs.has(slug)), urls: kept.urls.filter((url) => !files.has(url)) });
    // With rows left it stays: another tab may have removed one since they were read. The last removal takes it away.
    if (rows.length === 0) setLeftovers(false);
  }

  /** Clears unused pieces, then writes down how downloads ended: in that order, to make room for it. Only with the lock. */
  async function tidy(): Promise<void> {
    await sweep().catch((error) => console.error("downloads", error)); // what's left goes next time
    for (const [osmId, { was, is }] of unwritten) {
      try {
        await db.transaction("rw", db.downloads, async () => {
          const row = await db.downloads.get(osmId);
          // Deleted or changed since, perhaps by another tab: that counts, not this.
          if (row && isSame(row, was)) await db.downloads.put({ ...row, ...is });
        });
        unwritten.delete(osmId);
      } catch (error) {
        if (!isQuota(error)) throw error; // still no room: it's said meanwhile, and tried again next time
      }
    }
  }

  let waiting = false;
  /** Carries on once a new release of the app (or the first one) takes over this page. */
  function resumeOnNewRelease(): void {
    if (waiting) return;
    waiting = true;
    const taken = () => {
      waiting = false;
      void api.resume();
    };
    navigator.serviceWorker.addEventListener("controllerchange", taken, { once: true });
  }

  /** Counts pieces done, of all required; 100% is for the finished download only. */
  function progress(run: Run, pieces: number, total: number): void {
    run.done += pieces;
    const percent = Math.min(99, Math.floor((100 * run.done) / total));
    if (percent <= run.percent) return; // a new try counts again from what's stored
    run.percent = percent;
    // Only the number is new, so the list stays as it is: reading every row at each step would slow the download.
    if (!run.quiet) publish(entries(), { osmId: run.osmId, percent });
  }

  /** Fetches everything the trail needs that isn't stored yet. At the end the row holds the whole new copy, and its page. */
  async function fetchAll(run: Run): Promise<void> {
    const { signal } = run.stop;
    const ask = <T>(fn: (signal: AbortSignal) => Promise<T>) => limited(signal, (own = signal) => fn(own));
    const active = (await readDownload(db, run.osmId))?.active;

    const { photos = [], ...trail } = await ask(async (own) => {
      const res = await fetch(`/v1/trails/${encodeURIComponent(run.slug)}`, { cache: "no-store", signal: own });
      if (res.status === 404) throw new pagePack.NotListed(run.slug);
      if (!res.ok) throw new Error(`HTTP ${res.status} for ${run.slug}`);
      return servedSchema.parse(await res.json());
    });

    const wanted = FILES.map((file) => ({ file, tiles: tilesAround(trail.lines, CORRIDOR_M, MAX_ZOOM[file]) }));
    const keys = (version: string, file: MapFile, tiles: Tile[]) => tiles.map((tile) => tileKey(version, file, tile));
    /** The map's version for the new copy: the one it has, if asked to keep it and nothing is missing, else the server's. */
    const versionFor = async ({ file, tiles }: { file: MapFile; tiles: Tile[] }): Promise<string> => {
      const had = active?.[file];
      if (!run.map && had && (await db.headers.get(headerKey(had, file))) && (await storedKeys(db, keys(had, file, tiles))).size === tiles.length) return had;
      return ask((own) => map.version(file, own));
    };
    const versions = { basemap: "", terrain: "" };
    for (const want of wanted) versions[want.file] = await versionFor(want);

    const plan: Pending = {
      ...versions,
      tiles: wanted.flatMap(({ file, tiles }) => keys(versions[file], file, tiles)),
      files: [...pagePack.MAP_FILES],
      trail,
      bytes: 0,
      at: now(),
    };
    // With no copy yet it takes the address it was found at, so one that was renamed carries on there.
    await change(run, () => ({ pending: plan, stop: undefined, ...(!active && { slug: trail.slug, name: trail.name }) }));
    const stored = await storedKeys(db, plan.tiles);
    const total = plan.tiles.length + pagePack.MAP_FILES.length + 1;
    run.done = stored.size;

    const html = await ask((own) => pages.fetchPage(run.slug, own));
    const app = await pages.keepAppFiles(html, signal);
    plan.files.push(...app.urls);
    await change(run, () => ({ pending: plan }));
    progress(run, 1, total);
    const assets = await pages.keepMapAssets(signal);
    progress(run, pagePack.MAP_FILES.length, total);

    const missing: { key: string; tile: Tile; archive: ReturnType<MapSource["open"]> }[] = [];
    for (const { file, tiles } of wanted) {
      const archive = map.open(file, versions[file], signal);
      const key = headerKey(versions[file], file);
      if (!(await db.headers.get(key))) {
        const h = await ask(() => archive.getHeader());
        await keep(run, () => db.headers.put({ key, minzoom: h.minZoom, maxzoom: h.maxZoom, bounds: [h.minLon, h.minLat, h.maxLon, h.maxLat] }));
      }
      missing.push(...tiles.map((tile) => ({ key: tileKey(versions[file], file, tile), tile, archive })).filter((t) => !stored.has(t.key)));
    }
    await sixAtOnce(missing, async ({ key, tile, archive }) => {
      const got = await ask((own) => archive.getZxy(...tile, own));
      await keep(run, () => db.tiles.put({ key, data: got?.data ?? new ArrayBuffer(0) }));
      run.fetched++;
      progress(run, 1, total);
    });

    // Not required. The weather and alerts go into the copies the app keeps anyway, with their own rules.
    const freshen = (url: string) => ask((own) => fetch(url, { signal: own })).catch(() => {});
    const [kept] = await Promise.all([
      pages.keepPhotos(photos.map(({ file }) => `${TILES_URL}/${file}`), signal),
      freshen(`/weather/${cellOf(trail.start)}`),
      freshen("/conditions/alerts.json"),
    ]);

    const pack: Pack = { ...plan, files: [...plan.files, ...kept.urls], at: now() };
    if (!(await hasEveryPiece(db, pack, pages))) throw new Error("the browser cleared some pieces");
    pack.bytes = new Blob([html]).size + app.bytes + assets.bytes + kept.bytes;
    await db.tiles.where("key").anyOf(pack.tiles).each(({ data }) => { pack.bytes += data.byteLength; });
    // An update that found the same map: there's nothing newer to offer.
    const newest = run.map && FILES.every((file) => versions[file] === active?.[file]);
    // Its page was found, so it's listed. Said here, not later: if it goes before the copy is in place, that counts.
    await change(run, (row) => ({ pending: { ...pack, html }, newerMap: newest ? undefined : row.newerMap, unlisted: undefined }));
  }

  /**
   * Whether a whole copy waits to be put in place. The browser may have cleared some of its pieces since: then it's
   * only an unfinished copy again.
   */
  async function isWaiting(of: Of): Promise<boolean> {
    const { active, pending } = (await readDownload(db, of.osmId)) ?? {};
    if (!pending?.html) return false;
    if (await hasEveryPiece(db, pending, pages)) return true;
    // If its page is in place already, the copy in use has lost its own.
    const lostPage = active !== undefined && (await pages.savedAt(active.trail.slug)) !== active.at;
    await change(of, (row) => ({ pending: { ...pending, html: undefined }, broken: row.broken || lostPage || undefined }));
    return false;
  }

  /**
   * Makes the finished new copy the one in use: its page first, then the row. If the phone closes the app in between,
   * the row still has the page and names both copies' pieces, so either page works and the next run does this again.
   */
  async function putInPlace(of: Of): Promise<void> {
    const row = await readDownload(db, of.osmId);
    if (!row?.pending?.html) return;
    const { html, ...pack } = row.pending;
    await pages.putPage(pack.trail.slug, html, pack.at);
    const { slug, name } = pack.trail;
    const newerMap = isMapUpdate(row) ? undefined : row.newerMap;
    await change(of, () => ({ slug, name, active: pack, newerMap, pending: undefined, stop: undefined, broken: undefined }));
    unsure = false; // every piece has just been read
  }

  /** Fetches until it's done, trying again after a failure while that can help. Throws `Stopped` when it can't. */
  async function untilDone(run: Run): Promise<void> {
    const { signal } = run.stop;
    let failures = 0;
    let mapChanges = 0;
    for (;;) {
      const before = run.fetched;
      run.released = false;
      try {
        // One that's waiting is whole: only putting it in place failed last time.
        if (!(await isWaiting(run))) {
          await installed(signal);
          await fetchAll(run);
        }
        return await putInPlace(run);
      } catch (error) {
        if (signal.aborted || error instanceof Removed || error instanceof Stopped) throw error;
        if (isQuota(error)) throw new Stopped("no-room");
        if (error instanceof pagePack.ReleaseMismatch) {
          if (run.released) continue; // the new release is here now
          // The server's release may be newer than the one installed here: until that's fetched, no try can match.
          resumeOnNewRelease();
          await limited(signal, async () => (await navigator.serviceWorker.getRegistration())?.update()).catch(() => {});
          throw new Stopped("paused");
        }
        if (error instanceof MapChanged && ++mapChanges <= MAX_MAP_CHANGES) {
          run.percent = 0;
          continue;
        }
        if (!navigator.onLine) throw new Stopped("paused");
        failures = run.fetched > before ? 1 : failures + 1;
        if (failures >= MAX_FAILURES || error instanceof MapChanged || error instanceof pagePack.NotListed) {
          console.error("downloads", error);
          throw new Stopped("failed", error instanceof pagePack.NotListed);
        }
        await pause(RETRY_MS * failures, signal);
      }
    }
  }

  /**
   * Until the first install finishes, the app's own files aren't all there to keep. And a new release takes over the page
   * a second or so before it has cleared the old one's files: until it has, no page matches what's there.
   */
  async function installed(signal: AbortSignal): Promise<void> {
    try {
      await limited(signal, async (own) => {
        const { active } = await navigator.serviceWorker.ready;
        const worker = navigator.serviceWorker.controller ?? active;
        if (worker?.state === "activating") await new Promise((done) => worker.addEventListener("statechange", done, { once: true, signal: own }));
      }, INSTALL_MS);
    } catch {
      signal.throwIfAborted();
      resumeOnNewRelease();
      throw new Stopped("paused");
    }
  }

  async function hasRoom(): Promise<boolean> {
    const { quota, usage } = await (async () => storage.estimate())().catch((): StorageEstimate => ({})); // Safari before 17 can't say
    return quota === undefined || usage === undefined || quota - usage >= ROOM_BYTES;
  }

  /** One download, from wherever it got to until it's done or has to stop. Only with the lock. */
  async function download(row: Download, slug: string, map: boolean): Promise<Ended> {
    const quiet = row.active !== undefined && !row.broken && !map;
    // A whole copy only waits to be put in place, which needs no signal and hardly any room.
    const whole = row.pending?.html !== undefined;
    const run: Run = { osmId: row.osmId, slug, addedAt: row.addedAt, map, quiet, before: row.stop, released: false, stop: new AbortController(), percent: whole ? 99 : 0, done: 0, fetched: 0 };
    const released = () => { run.released = true; };
    current = run;
    navigator.serviceWorker.addEventListener("controllerchange", released);
    try {
      await tell();
      if (!whole) {
        if (!(await hasRoom())) throw new Stopped("no-room");
        if (!(await readDownloads(db)).rows.some((r) => r.active)) void (async () => storage.persist())().catch(() => {}); // asked once; a no changes nothing
        // An update is written down before anything is fetched, so one asked for with no signal carries on later.
        if (row.active && map && !isMapUpdate(row)) await change(run, (r) => ({ pending: r.active && { ...r.active, basemap: "", terrain: "", tiles: [], files: [], at: now() } }));
      }
      await untilDone(run);
      return "done";
    } catch (error) {
      if (run.stop.signal.aborted || error instanceof Removed) return "skipped";
      const why = error instanceof Stopped ? error.why : isQuota(error) ? "no-room" : undefined;
      if (!why) throw error;
      const was = await readDownload(db, run.osmId);
      if (was?.addedAt !== run.addedAt) return "skipped"; // deleted
      // A quiet refresh leaves the working copy as it was and says nothing; the next one starts again. Once a copy has
      // its page it's whole, and the page may already be in place: that's finished later, never dropped.
      const drop = (quiet || why === "no-room") && !was.pending?.html;
      hold(was, { pending: drop ? undefined : was.pending, stop: quiet ? run.before : why }); // `tidy` writes it down
      return error instanceof Stopped && error.notListed ? "not-listed" : "stopped";
    } finally {
      navigator.serviceWorker.removeEventListener("controllerchange", released);
      current = undefined;
    }
  }

  /** Waits for the lock, then does what `how` says is left to do for the download as it is by then. */
  const take = async (osmId: number, how: (row: Download) => { map: boolean } | undefined, newSlug?: string): Promise<Ended> => {
    const ended = await locked(async (): Promise<Ended> => {
      // A map update that stopped partway is carried on, even by a refresh: starting that would undo it.
      const go = (row: Download, todo?: { map: boolean }) => download(row, newSlug ?? row.slug, todo?.map || (row.active !== undefined && isMapUpdate(row)));
      try {
        let row = await readOne(osmId);
        if (row?.pending?.html) {
          if (await isWaiting(row)) {
            const ended = await go(row, how(row));
            if (ended !== "done") return ended;
          }
          row = await readOne(osmId);
        }
        const todo = row && how(row);
        return row && todo ? await go(row, todo) : "skipped";
      } finally {
        await tidy();
      }
    });
    return ended ?? "stopped"; // the phone's storage failed
  };

  const remove = async (clear: () => Promise<unknown>, isIts: (osmId: number) => boolean) => {
    await clear(); // first, so that nothing more is stored for it, in any tab
    setLeftovers(true);
    if (current && isIts(current.osmId)) current.stop.abort(new Removed());
    for (const notes of [unwritten, unbegun]) for (const osmId of [...notes.keys()].filter(isIts)) notes.delete(osmId);
    await tell();
    await locked(tidy);
  };

  const api = {
    /** Starts the trail's download, or carries on with it. Resolves when it stops for any reason: its state says which. */
    async add(slug: string): Promise<void> {
      const osmId = osmIdOf(slug);
      if (Number.isNaN(osmId)) return;
      // Asked for after the account was deleted: later than that mark, whatever the clock says, so it isn't cleared.
      const cleared = clearMark();
      const fresh: Download = { osmId, slug, name: slug, addedAt: Math.max(now(), (cleared ?? 0) + 1), after: cleared };
      let had = false;
      let wrote = false;
      try {
        await db.transaction("rw", db.downloads, async () => {
          const old = await readOne(osmId);
          const row = old && (cleared === undefined || !isBefore(old, cleared)) ? old : undefined;
          had = row !== undefined;
          if (row && !unfinished(row)) return;
          await db.downloads.put(row ? { ...row, stop: undefined } : fresh);
          wrote = true;
        });
        if (wrote) for (const notes of [unwritten, unbegun]) notes.delete(osmId);
      } catch (error) {
        if (!isQuota(error)) throw error;
        // A download that has a row can still go on: only clearing its last stop didn't fit.
        if (!had) unbegun.set(osmId, { slug, addedAt: fresh.addedAt, after: cleared, said: false });
      }
      await tell();
      if (had || wrote) await take(osmId, unfinished, slug);
    },
    /**
     * Carries on with every download that isn't finished, and clears what a run that was cut off left behind. Returns
     * the addresses the server didn't know, for upkeep.ts to settle.
     */
    async resume(): Promise<string[]> {
      const missing: string[] = [];
      await locked(tidy);
      for (const { osmId, slug, active, pending, stop, unlisted } of (await readAll()).rows) {
        // With no room, or no longer listed, it waits to be asked; a finished copy waiting for its page needs neither.
        if (pending?.html || (!unlisted && stop !== "no-room" && (pending || !active))) {
          if ((await take(osmId, unfinished)) === "not-listed") missing.push(slug);
        }
      }
      return missing;
    },
    remove: (osmId: number): Promise<void> => remove(() => db.downloads.delete(osmId), (its) => its === osmId),
    removeAll: (): Promise<void> => remove(() => db.downloads.clear(), () => true),
    /**
     * Removes everything downloaded before the account was deleted, going by the mark left then, and drops the mark. If
     * this fails or is cut off the mark stays, and upkeep.ts does it again. Pieces that couldn't be cleared have their
     * own. With no mark it has been done: by another tab, or for a later deletion.
     */
    async clearMarked(): Promise<void> {
      let at = clearMark();
      if (at === undefined) return;
      let gone: number[] = [];
      const clear = () =>
        db.transaction("rw", db.downloads, async () => {
          at = clearMark(); // it may have been done while this waited its turn
          const mark = at;
          if (mark === undefined) return;
          const old = db.downloads.filter((d) => isBefore(d, mark)); // a damaged row too
          gone = await old.primaryKeys();
          await db.downloads.bulkDelete(gone);
        });
      await remove(clear, (osmId) => {
        const note = unbegun.get(osmId);
        return gone.includes(osmId) || (note !== undefined && at !== undefined && isBefore(note, at));
      });
      if (at !== undefined) dropClearMark(at);
    },
    /**
     * Fetches a new copy of `d` (at `d.slug`, if the trail has moved) and swaps it in. `map` false keeps the map's
     * version. `when`: only if that's so once it's this one's turn, because another tab may have done it already.
     */
    run: (d: Download, { map, when = () => true }: { map: boolean; when?: (row: Download) => boolean }): Promise<Ended> => take(d.osmId, (row) => (when(row) ? { map } : undefined), d.slug),

    /** For the screens: every download, and how many are damaged. */
    readAll,

    // For upkeep.ts:
    read: async (): Promise<Download[]> => (await readAll()).rows,
    tell,
    /** The phone couldn't be read, so the list stops saying that any copy works until `inspect` succeeds. */
    async doubt(): Promise<void> {
      unsure = true;
      await tell();
    },
    /**
     * Whether the copies in use in `rows` have lost a required piece, their page included: for each, a test for its row
     * as it is when that's written down. The caches are listed once, after the rows were read: before, a copy finished
     * in between would seem to have lost its files. One replaced since is `mark`'s to leave alone.
     */
    async inspect(rows: Download[]): Promise<{ d: Download; isBroken: (now: Download) => boolean }[]> {
      const kept = await pages.keptNow();
      const found = [];
      for (const d of rows) {
        if (!d.active) continue;
        const whole = await hasEveryPiece(db, d.active, { keptNow: async () => kept });
        const page = await pages.savedAt(d.active.trail.slug);
        // While a new copy is swapped in, its page goes first, and the row still has both.
        found.push({ d, isBroken: ({ active, pending }: Download) => !whole || !(page === active?.at || (pending?.html && page === pending.at)) });
      }
      unsure = false;
      return found;
    },
    /** Writes down something found out about `d`'s copy. Returns false if that copy has been deleted or replaced meanwhile. */
    async mark(d: Download, found: (row: Download) => Partial<Download>): Promise<boolean> {
      let row: Download | undefined;
      try {
        await keep(d, async (now) => {
          if (now.active?.at !== d.active?.at) throw new Removed();
          row = now;
          await db.downloads.put({ ...asIs(now), ...found(now) });
        });
        unwritten.delete(d.osmId);
      } catch (error) {
        if (error instanceof Removed) return false;
        if (!row || !isQuota(error)) throw error;
        hold(row, found(row));
      }
      await tell();
      return true;
    },
  };
  return api;
}

export const downloads = createDownloads();
