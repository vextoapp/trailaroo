import "fake-indexeddb/auto"; // before Dexie, which looks for IndexedDB as it loads
import type { Position } from "@trailaroo/core/client";
import { CORRIDOR_M, tilesAround } from "@trailaroo/core/tile-cover";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type Download, type DownloadsDb, headerKey, MAX_ZOOM, type MapFile, openDownloads, tileKey } from "./db";
import { createDownloads } from "./downloader";
import { type Entry, entries, hasDownloads, publish, setAutoOn } from "./index-store";
import { keepDownloads } from "./keep-downloads";
import { MapChanged, type MapSource } from "./map-source";
import { APP_FILES, MAP_ASSETS, MAP_FILES, PAGES } from "./page-pack";
import { createUpkeep } from "./upkeep";

const ORIGIN = "https://app.example";
const PRECACHE = "serwist-precache-v2-https://app.example/";
const chunk = (build: string) => `/_next/static/chunks/${build}.js`;
const manifest = (build: string) => `/_next/static/${build}/_buildManifest.js`;
const PHOTO = "photos/1-aaaaaaaa.jpg";
const MB = 1_000_000;
const HOUR = 3_600_000;
const FILES = ["basemap", "terrain"] as const;

/** Cache Storage in memory, holding text: Node can lose a cloned body. */
class Store {
  files = new Map<string, string>();
  /** When each page says it was saved. */
  saved = new Map<string, string>();
  keys = async () => [...this.files.keys()].map((url) => new Request(url));
  match = async (key: string | Request) => {
    const url = typeof key === "string" ? new URL(key, ORIGIN).href : key.url;
    const body = this.files.get(url);
    return body === undefined ? undefined : new Response(body, { headers: { "X-Saved-At": this.saved.get(url) ?? "" } });
  };
  put = async (key: string, response: Response) => {
    const url = new URL(key, ORIGIN).href;
    this.saved.set(url, response.headers.get("X-Saved-At") ?? "");
    this.files.set(url, await response.text());
  };
  delete = async (key: string) => this.files.delete(new URL(key, ORIGIN).href);
}
let stores: Map<string, Store>;
const store = (name: string) => {
  const s = stores.get(name) ?? new Store();
  stores.set(name, s);
  return s;
};
const held = (name: string) => [...store(name).files.keys()].map((url) => url.replace(ORIGIN, "")).sort();
const page = (slug: string) => store(PAGES).files.get(`${ORIGIN}/trails/${slug}`);

/** The server: its trails by address, its release and its map files' version. `asked` is every request, tiles by key. */
let trails: Record<string, { osmId: number; line: Position[] }>;
let build: string;
let version: string;
let asked: string[];
/** Called before each request is answered; what it throws, the request fails with. */
let before: (what: string) => unknown;
/** Answers for the trail list instead of the real one. */
let list: (() => Response) | undefined;
const ask = async (what: string, signal?: AbortSignal | null) => {
  asked.push(what);
  await before(what);
  signal?.throwIfAborted();
};
const askedTiles = () => asked.filter((a) => /\|\d/.test(a));
const askedLists = () => asked.filter((a) => a.startsWith("/trails.geojson"));

/** The list as the app serves it, with enough other trails to be believed. */
const wholeList = (others = 300) => ({
  type: "FeatureCollection",
  features: [...Object.keys(trails), ...Array.from({ length: others }, (_, i) => `other-${i}-${5000 + i}`)].map((slug) => ({ type: "Feature", properties: { slug, name: slug, family: "foot" }, geometry: { type: "MultiLineString", coordinates: [] } })),
});
const network = async (url: string, init?: RequestInit): Promise<Response> => {
  await ask(url, init?.signal);
  if (url.startsWith("/trails.geojson")) return list?.() ?? Response.json(wholeList());
  const slug = url.split("/").at(-1) ?? "";
  const trail = trails[slug];
  if (/^(\/v1)?\/trails\//.test(url) && !trail) return new Response("", { status: 404 });
  if (url.startsWith("/v1/trails/")) return Response.json({ osmId: trail?.osmId, slug, name: `Trail ${build}`, lines: [trail?.line], lengthM: 450, start: trail?.line[0], photos: [{ file: PHOTO, title: "x" }] });
  if (url.startsWith("/trails/")) return new Response(`<html>${slug} <link href="${chunk(build)}"/> ${build}`);
  return new Response("body");
};
const map: MapSource = {
  version: async (file, signal) => {
    await ask(`version ${file}`, signal);
    return `${version}-${file}`;
  },
  open: (file, wanted) => {
    const same = () => {
      if (`${version}-${file}` !== wanted) throw new MapChanged(file);
    };
    return {
      getHeader: async () => {
        await ask(`header ${file}`);
        same();
        return { minZoom: 0, maxZoom: MAX_ZOOM[file], minLon: 148, minLat: -36, maxLon: 151, maxLat: -33 } as Awaited<ReturnType<ReturnType<MapSource["open"]>["getHeader"]>>;
      },
      getZxy: async (z, x, y, signal) => {
        await ask(tileKey(wanted, file, [z, x, y]), signal);
        same();
        return { data: new TextEncoder().encode(version).buffer };
      },
    };
  },
};

/** Web Locks for every tab: for each name one holder at a time, in order. */
function lockManager() {
  const last = new Map<string, Promise<unknown>>();
  return {
    request: <T>(name: string, fn: () => Promise<T>): Promise<T> => {
      const turn = (last.get(name) ?? Promise.resolve()).then(fn);
      last.set(name, turn.catch(() => {}));
      return turn;
    },
  };
}

let n = 0;
let db: DownloadsDb;
let clock: number;
let free: number;
let locks: ReturnType<typeof lockManager>;
let nav: { onLine: boolean };
/** One tab. */
function tab() {
  const downloads = createDownloads({ db, map, locks, now: () => clock, storage: { estimate: async () => ({ quota: 1000 * MB, usage: 1000 * MB - free }), persist: async () => true } });
  return { downloads, ...createUpkeep({ downloads, map, locks, now: () => clock }) };
}
/** A tab with these trails downloaded, and nothing asked for since. */
async function withDownloads(...slugs: string[]) {
  const t = tab();
  for (const slug of slugs) await t.downloads.add(slug);
  asked = [];
  return t;
}

const row = (osmId: number) => db.downloads.get(osmId) as Promise<Download | undefined>;
const entry = (osmId: number): Entry | undefined => entries().find((e) => e.osmId === osmId);
const storedTiles = async () => (await db.tiles.toCollection().primaryKeys()).sort();
const keysOf = (slug: string, at: string) =>
  FILES.flatMap((file: MapFile) => tilesAround([trails[slug]?.line ?? []], CORRIDOR_M, MAX_ZOOM[file]).map((tile) => tileKey(`${at}-${file}`, file, tile))).sort();
const lostTile = () => tileKey("v1-basemap", "basemap", [0, 0, 0]);
const noSignal = () => {
  nav.onLine = false;
  throw new TypeError("Failed to fetch");
};
function release(name: string) {
  build = name;
  store(PRECACHE).files.clear();
  for (const url of [chunk(name), manifest(name)]) store(PRECACHE).files.set(ORIGIN + url, "12345");
}
/** Everything on the phone, to show that nothing changed. */
const everything = async () => ({
  rows: await db.downloads.toArray(),
  tiles: await storedTiles(),
  headers: await db.headers.toCollection().primaryKeys(),
  caches: [PAGES, APP_FILES, MAP_ASSETS].map((name) => [...store(name).files]),
});
/** Runs `work` to its end, moving the clock on whenever it waits. */
async function through<T>(work: Promise<T>): Promise<T> {
  let done = false;
  const settled = work.finally(() => { done = true; });
  settled.catch(() => {});
  while (!done) {
    for (let i = 0; i < 100; i++) await new Promise((next) => setImmediate(next));
    if (!done) await vi.advanceTimersByTimeAsync(1000);
  }
  return settled;
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  trails = {
    "near-1": { osmId: 1, line: [[149.13, -35.28], [149.135, -35.28]] },
    "far-3": { osmId: 3, line: [[150.31, -33.71], [150.315, -33.71]] },
  };
  stores = new Map();
  asked = [];
  version = "v1";
  before = () => {};
  list = undefined;
  clock = 1_000 * HOUR;
  free = 500 * MB;
  db = openDownloads(`u${n++}`);
  locks = lockManager();
  const registration = { active: {}, update: async () => {} };
  nav = Object.assign({ onLine: true }, { serviceWorker: Object.assign(new EventTarget(), { ready: Promise.resolve(registration), getRegistration: async () => registration }) });
  const kept = new Map<string, string>();
  vi.stubGlobal("window", new EventTarget());
  vi.stubGlobal("localStorage", { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => kept.set(k, v), removeItem: (k: string) => kept.delete(k) });
  vi.stubGlobal("location", { origin: ORIGIN });
  vi.stubGlobal("navigator", nav);
  vi.stubGlobal("fetch", network);
  vi.stubGlobal("caches", { open: async (name: string) => store(name), keys: async () => [...stores.keys()] });
  release("release-one");
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  db.close();
});

describe("check", () => {
  it("a missing tile takes the mark away, and with no signal nothing is asked for", async () => {
    const { check } = await withDownloads("near-1");
    await db.tiles.delete(lostTile());
    nav.onLine = false;
    await check();
    expect((await row(1))?.broken).toBe(true);
    expect(entry(1)?.state).toBe("broken");
    expect(asked).toEqual([]);
  });

  it("with signal it repairs itself, fetching only that tile", async () => {
    const { check } = await withDownloads("near-1");
    await db.tiles.delete(lostTile());
    await check();
    expect(askedTiles()).toEqual([lostTile()]);
    expect(entry(1)?.state).toBe("ready");
    expect((await row(1))?.broken).toBeUndefined();
    expect(await storedTiles()).toEqual(keysOf("near-1", "v1"));
  });

  it("with automatic downloads off it stays broken", async () => {
    const { check } = await withDownloads("near-1");
    setAutoOn(false);
    await db.tiles.delete(lostTile());
    await check();
    expect(entry(1)?.state).toBe("broken");
    expect(asked).toEqual([]);
  });

  it("with Data Saver on it stays broken too, and is repaired once that's off", async () => {
    const { check } = await withDownloads("near-1");
    Object.assign(nav, { connection: { saveData: true } });
    await db.tiles.delete(lostTile());
    await check();
    expect(entry(1)?.state).toBe("broken");
    expect(asked).toEqual([]);
    Object.assign(nav, { connection: { saveData: false } });
    await check();
    expect(entry(1)?.state).toBe("ready");
  });

  it.each([
    ["the page", () => store(PAGES).delete("/trails/near-1")],
    ["an app file", () => store(APP_FILES).delete(chunk("release-one"))],
    ["the map's lettering", () => store(MAP_ASSETS).delete(MAP_FILES[0] ?? "")],
    ["a map file's header", () => db.headers.delete(headerKey("v1-terrain", "terrain"))],
  ])("%s missing is broken too, and is repaired", async (_name, lose) => {
    const { check } = await withDownloads("near-1", "far-3");
    await lose();
    setAutoOn(false);
    await check();
    expect(entry(1)?.state).toBe("broken");
    setAutoOn(true);
    await check();
    expect(entry(1)?.state).toBe("ready");
    expect(page("near-1")).toContain("release-one");
    expect(askedTiles()).toEqual([]);
    asked = [];
    await check();
    expect([entry(1)?.state, asked]).toEqual(["ready", []]);
  });

  it("a missing photo isn't broken", async () => {
    const { check } = await withDownloads("near-1");
    await store(MAP_ASSETS).delete(held(MAP_ASSETS).find((url) => url.endsWith(PHOTO)) ?? "");
    await check();
    expect([entry(1)?.state, asked]).toEqual(["ready", []]);
  });

  it("goes by what's stored, never by the quick list", async () => {
    const { check } = await withDownloads("near-1", "far-3");
    nav.onLine = false;
    await db.tiles.where("key").startsWith("v1-terrain").delete();
    publish([]);
    await check();
    expect(entries().map((e) => e.state)).toEqual(["broken", "broken"]);
  });

  it("looks at one download when asked to", async () => {
    const { check } = await withDownloads("near-1", "far-3");
    nav.onLine = false;
    await db.tiles.clear();
    await check(3);
    expect([entry(1)?.state, entry(3)?.state]).toEqual(["ready", "broken"]);
  });

  it("a piece another download brought back makes it whole again", async () => {
    const { check } = await withDownloads("near-1");
    const lost = await db.tiles.get(lostTile());
    nav.onLine = false;
    await db.tiles.delete(lostTile());
    await check();
    if (lost) await db.tiles.put(lost);
    await check();
    expect(entry(1)?.state).toBe("ready");
    expect((await row(1))?.broken).toBeUndefined();
  });

  it("an update that swaps the copy during the check isn't called broken", async () => {
    const { check } = await withDownloads("near-1");
    nav.onLine = false;
    await db.tiles.delete(lostTile()); // as another tab leaves it: the old copy's pieces gone, and a new copy in the row
    store(PAGES).keys = async () => {
      const d = await row(1);
      if (d?.active) await db.downloads.put({ ...d, active: { ...d.active, at: clock + 1 } });
      return [];
    };
    await check();
    expect((await row(1))?.broken).toBeUndefined();
    expect(entry(1)?.state).toBe("ready");
  });

  it("two tabs repair it once", async () => {
    const [one, other] = [await withDownloads("near-1"), tab()];
    await db.tiles.delete(lostTile());
    await Promise.all([one.check(), other.check()]);
    expect(asked.filter((a) => a === "/v1/trails/near-1")).toHaveLength(1);
    expect(entry(1)?.state).toBe("ready");
  });

  it("a repair with no room is tried once, then waits to be asked", async () => {
    const { check } = await withDownloads("near-1");
    await db.tiles.delete(lostTile());
    free = 49 * MB;
    await check();
    expect(entry(1)).toMatchObject({ state: "broken", stopped: "no-room" });
    free = 500 * MB;
    await check();
    expect(asked).toEqual([]);
    expect(entry(1)?.state).toBe("broken");
  });

  it("on a phone too full to write it down, it still says broken, and writes it once there's room", async () => {
    const { downloads, check } = await withDownloads("near-1");
    await db.tiles.delete(lostTile());
    nav.onLine = false;
    const full = vi.spyOn(db.downloads, "put").mockImplementation(() => { throw new DOMException("full", "QuotaExceededError"); });
    await check();
    expect(entry(1)?.state).toBe("broken");
    await check();
    expect(entry(1)?.state).toBe("broken");
    full.mockRestore();
    await downloads.remove(9); // anything that tidies up
    expect((await row(1))?.broken).toBe(true);
  });

  /** Finds a tile missing while nothing can be written. Returns the way to make room. */
  async function brokenWhileFull(check: () => Promise<void>) {
    await db.tiles.delete(lostTile());
    nav.onLine = false;
    const full = vi.spyOn(db.downloads, "put").mockImplementation(() => { throw new DOMException("full", "QuotaExceededError"); });
    await check();
    nav.onLine = true;
    expect(entry(1)?.state).toBe("broken");
    return () => full.mockRestore();
  }

  it("a repair on a phone that's still full says both: broken, and no room", async () => {
    const { check } = await withDownloads("near-1");
    await brokenWhileFull(check);
    await check();
    expect(entry(1)).toMatchObject({ state: "broken", stopped: "no-room" });
  });

  it("what couldn't be written is written with the next thing found out, and no longer once it isn't so", async () => {
    const { check, settleMissing } = await withDownloads("near-1");
    const lost = await db.tiles.get(lostTile());
    const makeRoom = await brokenWhileFull(check);
    makeRoom();
    delete trails["near-1"];
    await settleMissing("near-1");
    expect(await row(1)).toMatchObject({ broken: true, unlisted: true });
    if (lost) await db.tiles.put(lost);
    await check();
    expect(entry(1)?.state).toBe("ready");
  });

  it("a copy found broken when that couldn't be written stays broken after a repair that fails", async () => {
    const { check } = await withDownloads("near-1");
    const makeRoom = await brokenWhileFull(check);
    makeRoom();
    before = (what) => { if (what.includes("|")) noSignal(); };
    await check();
    expect(entry(1)).toMatchObject({ state: "broken", stopped: "paused" });
    expect(await row(1)).toMatchObject({ broken: true, stop: "paused" });
  });

  it("storage that can't be read changes nothing on the phone, isn't called ready, and nothing is thrown", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const { check, keepUp } = await withDownloads("near-1");
    const was = await everything();
    store(PAGES).keys = async () => { throw new DOMException("x", "UnknownError"); };
    await check();
    await keepUp();
    expect(entry(1)?.state).toBe("broken");
    expect(await everything()).toEqual(was);
  });

  /** A refresh that's whole but for its page, which didn't fit, and then a tile that both copies use is lost. */
  async function waitingThenTileLost() {
    const t = await withDownloads("near-1");
    clock += 25 * HOUR;
    const { put } = store(PAGES);
    store(PAGES).put = async () => { throw new DOMException("full", "QuotaExceededError"); };
    await t.refresh();
    store(PAGES).put = put;
    expect((await row(1))?.pending?.html).toBeDefined();
    await db.tiles.delete(lostTile());
    asked = [];
    return t;
  }

  it("a tile lost while a whole copy waits is fetched before anything is called ready", async () => {
    const { check } = await waitingThenTileLost();
    await check();
    expect(askedTiles()).toEqual([lostTile()]);
    expect(await storedTiles()).toEqual(keysOf("near-1", "v1"));
    expect(entry(1)?.state).toBe("ready");
    expect((await row(1))?.pending).toBeUndefined();
  });

  it("the same with no signal stays broken, until there is some", async () => {
    const { keepUp } = await waitingThenTileLost();
    before = noSignal;
    nav.onLine = false;
    await keepUp();
    expect(entry(1)?.state).toBe("broken");
    expect((await row(1))?.broken).toBe(true);
    before = () => {};
    nav.onLine = true;
    await keepUp();
    expect(await storedTiles()).toEqual(keysOf("near-1", "v1"));
    expect(entry(1)?.state).toBe("ready");
  });

  it("a tile lost between two tries to put the new copy in place is fetched too", async () => {
    const { refresh } = await withDownloads("near-1");
    clock += 25 * HOUR;
    const { put } = store(PAGES);
    store(PAGES).put = async () => {
      store(PAGES).put = put;
      await db.tiles.delete(lostTile());
      throw new DOMException("x", "UnknownError");
    };
    await through(refresh());
    expect(askedTiles()).toEqual([lostTile()]);
    expect(await storedTiles()).toEqual(keysOf("near-1", "v1"));
    expect((await row(1))?.active?.at).toBe(clock);
  });

  it("a page that belongs to another copy is broken: its app files may be gone", async () => {
    const { check } = await withDownloads("near-1");
    nav.onLine = false;
    store(PAGES).saved.set(`${ORIGIN}/trails/near-1`, "5");
    await check();
    expect(entry(1)?.state).toBe("broken");
  });

  it("lists the caches once, however many downloads there are", async () => {
    const { check } = await withDownloads("near-1", "far-3");
    const lists = [PAGES, APP_FILES, MAP_ASSETS].map((name) => vi.spyOn(store(name), "keys"));
    await check();
    expect(lists.map((list) => list.mock.calls.length <= 1)).toEqual([true, true, true]);
    expect(lists[1]?.mock.calls).toHaveLength(1);
  });

  it.each([["its page is in place and its row isn't written yet", false], ["it's all in place and the old pieces are cleared", true]])("an update under way during the check, when %s, isn't called broken", async (_name, finished) => {
    const { downloads, check } = await withDownloads("near-1");
    const other = tab();
    const d = await row(1);
    clock += HOUR;
    version = "v2";
    release("release-two");
    let updated: Promise<unknown> | undefined;
    let placed = () => {};
    const inPlace = new Promise<void>((done) => { placed = done; });
    let goOn = () => {};
    const { put } = store(PAGES);
    store(PAGES).put = async (key, response) => {
      await put(key, response);
      placed();
      if (!finished) await new Promise<void>((done) => { goOn = done; });
    };
    const files = store(APP_FILES);
    const keys = files.keys;
    files.keys = async () => {
      files.keys = keys;
      const before = await keys(); // the check has its rows, and now its listing
      if (d) updated = other.downloads.run(d, { map: true });
      await (finished ? updated : inPlace);
      return before;
    };
    const seen: (string | undefined)[] = [];
    window.addEventListener("trailaroo:downloads", () => seen.push(entry(1)?.state));
    nav.onLine = true;
    setAutoOn(false);
    await check();
    expect((await row(1))?.broken).toBeUndefined();
    goOn();
    await updated;
    expect(seen).not.toContain("broken");
    await downloads.resume();
    expect(entry(1)?.state).toBe("ready");
    expect(await storedTiles()).toEqual(keysOf("near-1", "v2"));
  });

  it("leaves unfinished downloads alone", async () => {
    const { downloads, check } = tab();
    before = (what) => { if (what.includes("|")) noSignal(); };
    await downloads.add("near-1");
    const was = await everything();
    asked = [];
    nav.onLine = true;
    await check();
    expect(await everything()).toEqual(was);
    expect(asked).toEqual([]);
    expect(entry(1)?.state).toBe("paused");
  });
});

describe("refresh", () => {
  it("a copy 23 hours old makes no request", async () => {
    const { refresh } = await withDownloads("near-1");
    clock += 23 * HOUR;
    await refresh();
    expect(asked).toEqual([]);
  });

  it("a copy 25 hours old gets the page and trail again, and keeps its tiles", async () => {
    const { refresh } = await withDownloads("near-1");
    const states = new Set<string | undefined>();
    before = () => void states.add(entry(1)?.state);
    clock += 25 * HOUR;
    release("release-two");
    await refresh();
    expect(page("near-1")).toContain("release-two");
    expect((await row(1))?.active).toMatchObject({ at: clock, basemap: "v1-basemap", trail: { name: "Trail release-two" } });
    expect(askedTiles()).toEqual([]);
    expect(await storedTiles()).toEqual(keysOf("near-1", "v1"));
    expect(entry(1)?.state).toBe("ready");
    expect(states).toEqual(new Set(["ready"]));
    asked = [];
    await refresh();
    expect(asked).toEqual([]);
  });

  it("a newer map is offered, for every download, and none of it fetched", async () => {
    const { refresh } = await withDownloads("near-1");
    clock += 20 * HOUR;
    await tab().downloads.add("far-3");
    asked = [];
    clock += 5 * HOUR;
    version = "v2";
    await refresh();
    expect([(await row(1))?.newerMap, (await row(3))?.newerMap]).toEqual([true, true]);
    expect(entries().map((e) => e.state)).toEqual(["newer-map", "newer-map"]);
    expect(askedTiles()).toEqual([]);
    expect(asked.filter((a) => a.startsWith("version"))).toHaveLength(2);
    expect(asked.filter((a) => a.startsWith("/v1/"))).toEqual(["/v1/trails/near-1"]);
    expect((await row(1))?.active?.basemap).toBe("v1-basemap");
  });

  it.each([
    ["no signal", noSignal],
    ["a server in trouble", () => { throw new Error("HTTP 503"); }],
  ])("a failure changes nothing: %s", async (_name, fail) => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const { refresh } = await withDownloads("near-1");
    const was = await everything();
    clock += 25 * HOUR;
    before = fail;
    await through(refresh());
    expect(await everything()).toEqual(was);
    expect(entry(1)).toEqual({ osmId: 1, slug: "near-1", state: "ready", bytes: was.rows[0]?.active?.bytes });
  });

  it("a map server that doesn't answer doesn't hold the details back", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const { refresh } = await withDownloads("near-1");
    clock += 25 * HOUR;
    before = (what) => { if (what.startsWith("version")) throw new Error("HTTP 503"); };
    await refresh();
    expect((await row(1))?.active?.at).toBe(clock);
  });

  it("a phone clock that was ahead when it downloaded doesn't stop refreshes", async () => {
    const { refresh } = await withDownloads("near-1");
    clock -= 365 * 24 * HOUR;
    await refresh();
    expect((await row(1))?.active?.at).toBe(clock);
  });

  /** The order copies are gone through in: random, so the tests set it. `restoreAllMocks` puts it back. */
  const inOrder = () => void vi.spyOn(Math, "random").mockReturnValue(0);
  const inReverse = () => {
    let next = 1;
    vi.spyOn(Math, "random").mockImplementation(() => { next /= 2; return next; });
  };

  it("a copy that always fails doesn't keep the others from being refreshed", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    trails["mid-2"] = { osmId: 2, line: [[149.9, -34.2], [149.905, -34.2]] };
    const { refresh } = await withDownloads("near-1", "mid-2", "far-3");
    const then = clock;
    before = (what) => { if (what === "/v1/trails/near-1") throw new Error("HTTP 500"); };
    const refreshed = async () => (await db.downloads.toArray()).map((d) => d.active?.at);
    clock += 25 * HOUR;
    inOrder();
    await through(refresh());
    expect(await refreshed()).toEqual([then, then, then]); // it came first, so this time it stopped there
    inReverse();
    await through(refresh());
    expect(await refreshed()).toEqual([then, clock, clock]);
  });

  it("on a connection that never answers it stops after the first copy", async () => {
    inOrder();
    vi.spyOn(console, "error").mockImplementation(() => {});
    const { refresh } = await withDownloads("near-1", "far-3");
    const was = await everything();
    clock += 25 * HOUR;
    before = () => new Promise(() => {});
    await through(refresh());
    expect(new Set(asked.filter((a) => a.startsWith("/v1/")))).toEqual(new Set(["/v1/trails/near-1"]));
    expect(await everything()).toEqual(was);
  });

  it("on a phone whose storage fails it stops after the first copy", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const { refresh } = await withDownloads("near-1", "far-3");
    clock += 25 * HOUR;
    const get = vi.spyOn(db.downloads, "get").mockRejectedValue(new DOMException("x", "UnknownError") as never);
    await refresh();
    expect(get).toHaveBeenCalledTimes(1);
  });

  it("goes on to the next after one that's gone, and after one another tab has just done", async () => {
    inOrder();
    vi.spyOn(console, "error").mockImplementation(() => {});
    trails["mid-2"] = { osmId: 2, line: [[149.9, -34.2], [149.905, -34.2]] };
    const { downloads, refresh } = await withDownloads("near-1", "mid-2", "far-3");
    delete trails["near-1"];
    clock += 25 * HOUR;
    const other = tab();
    const mid = await row(2);
    before = async (what) => {
      if (what !== "/v1/trails/near-1" || !mid) return;
      void other.downloads.run(mid, { map: false }); // next in line for the lock
    };
    await refresh();
    expect(asked.filter((a) => a === "/v1/trails/mid-2")).toHaveLength(1);
    expect((await downloads.read()).map((d) => [d.unlisted, d.active?.at === clock])).toEqual([[true, false], [undefined, true], [undefined, true]]);
  });

  it("with no signal it asks for nothing", async () => {
    const { refresh } = await withDownloads("near-1");
    clock += 25 * HOUR;
    nav.onLine = false;
    await refresh();
    expect(asked).toEqual([]);
  });

  it("two tabs refresh once", async () => {
    const [one, other] = [await withDownloads("near-1"), tab()];
    clock += 25 * HOUR;
    await Promise.all([one.refresh(), other.refresh()]);
    for (const what of ["/v1/trails/near-1", "/trails/near-1", "version basemap"]) expect(asked.filter((a) => a === what)).toHaveLength(1);
  });

  it("a broken copy isn't repaired by it while automatic downloads are off", async () => {
    const { check, refresh } = await withDownloads("near-1");
    setAutoOn(false);
    await db.tiles.delete(lostTile());
    await check();
    clock += 25 * HOUR;
    await refresh();
    expect(asked).toEqual([]);
    expect(entry(1)?.state).toBe("broken");
  });
});

describe("updateMap", () => {
  async function behind(...slugs: string[]) {
    const t = await withDownloads(...slugs);
    clock += 25 * HOUR;
    version = "v2";
    await t.refresh();
    asked = [];
    return t;
  }

  it("every tile is then the new version and the old ones are gone", async () => {
    const { updateMap } = await behind("near-1", "far-3");
    const states = new Set<string | undefined>();
    before = () => void states.add(entry(1)?.state);
    await updateMap(1);
    expect(states).toEqual(new Set(["updating"]));
    expect((await row(1))?.active).toMatchObject({ basemap: "v2-basemap", terrain: "v2-terrain" });
    expect(await storedTiles()).toEqual([...new Set([...keysOf("near-1", "v2"), ...keysOf("far-3", "v1")])].sort());
    expect(entries().map((e) => e.state)).toEqual(["ready", "newer-map"]);
  });

  it("all with a newer map, and no others", async () => {
    const { updateMap, refresh } = await behind("near-1");
    await tab().downloads.add("far-3");
    asked = [];
    await Promise.all([updateMap(), tab().updateMap()]);
    expect(asked.filter((a) => a.startsWith("/v1/"))).toEqual(["/v1/trails/near-1"]);
    expect(entries().map((e) => e.state)).toEqual(["ready", "ready"]);
    await refresh();
    expect(await storedTiles()).toEqual([...new Set([...keysOf("near-1", "v2"), ...keysOf("far-3", "v2")])].sort());
  });

  it("Update tapped twice updates once, and tapped after one that stopped carries on", async () => {
    const { updateMap } = await behind("near-1");
    await Promise.all([updateMap(1), updateMap(1)]);
    expect(asked.filter((a) => a.startsWith("/v1/"))).toEqual(["/v1/trails/near-1"]);
    version = "v3";
    clock += 25 * HOUR;
    await tab().refresh();
    before = (what) => { if (what.includes("v3-terrain|")) noSignal(); };
    await updateMap(1);
    expect(entry(1)?.stopped).toBe("paused");
    before = () => {};
    nav.onLine = true;
    await db.downloads.update(1, { newerMap: undefined }); // even if the offer has gone
    await updateMap(1);
    expect(await storedTiles()).toEqual(keysOf("near-1", "v3"));
  });

  it("without room for both it says so, and the old copy still works", async () => {
    const { updateMap, check } = await behind("near-1");
    free = 49 * MB;
    await updateMap();
    expect(entry(1)).toMatchObject({ state: "newer-map", stopped: "no-room" });
    expect(await storedTiles()).toEqual(keysOf("near-1", "v1"));
    await check();
    expect(entry(1)?.state).toBe("newer-map");
    expect(asked).toEqual([]);
  });
});

describe("settleMissing", () => {
  const rename = () => {
    const trail = trails["near-1"];
    delete trails["near-1"];
    if (trail) trails["new-name-1"] = trail;
  };

  it("a renamed trail's download moves to the new address", async () => {
    const { settleMissing } = await withDownloads("near-1", "far-3");
    rename();
    expect(await settleMissing("near-1")).toEqual({ movedTo: "new-name-1" });
    expect(await row(1)).toMatchObject({ slug: "new-name-1", active: { trail: { slug: "new-name-1" } } });
    expect(held(PAGES)).toEqual(["/trails/far-3", "/trails/new-name-1"]);
    expect(entry(1)).toMatchObject({ slug: "new-name-1", state: "ready" });
    expect(askedTiles()).toEqual([]);
    // Opened at the old address once more: it has already moved.
    asked = [];
    expect(await settleMissing("near-1")).toEqual({ movedTo: "new-name-1" });
    expect(asked).toEqual(askedLists());
  });

  it("asks for the list past the service worker's own copy and the browser's cache", async () => {
    const { settleMissing } = await withDownloads("near-1");
    const fetched = vi.fn(network);
    vi.stubGlobal("fetch", fetched);
    await settleMissing("near-1");
    expect(fetched.mock.calls).toEqual([[expect.stringMatching(/^\/trails\.geojson\?./), expect.objectContaining({ cache: "no-store", headers: { "X-Offline-Download": "1" } })]]);
  });

  it("two tabs move it once, and one already moved doesn't wait for other downloads", async () => {
    const [one, other] = [await withDownloads("near-1"), tab()];
    rename();
    expect(await Promise.all([one.settleMissing("near-1"), other.settleMissing("near-1")])).toEqual([{ movedTo: "new-name-1" }, { movedTo: "new-name-1" }]);
    expect(asked.filter((a) => a === "/v1/trails/new-name-1")).toHaveLength(1);
    void locks.request("trailaroo-downloads", () => new Promise(() => {}));
    expect(await other.settleMissing("near-1")).toEqual({ movedTo: "new-name-1" });
  });

  it("an unfinished first download of a trail that's gone stops asking for it, until it's asked for again", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const { downloads, settleMissing } = tab();
    before = (what) => { if (what.includes("|")) noSignal(); };
    await downloads.add("near-1");
    before = () => {};
    nav.onLine = true;
    const trail = trails["near-1"];
    delete trails["near-1"];
    expect(await settleMissing("near-1")).toBe("unlisted");
    expect(entry(1)).toEqual({ osmId: 1, slug: "near-1", state: "failed", unlisted: true, bytes: undefined });
    asked = [];
    await downloads.resume();
    expect(asked).toEqual([]);
    if (trail) trails["near-1"] = trail;
    await downloads.add("near-1");
    expect(entry(1)?.state).toBe("ready");
    expect(entry(1)?.unlisted).toBeUndefined();
  });

  it("a trail that isn't in the list is unlisted, and its copy is kept", async () => {
    const { settleMissing } = await withDownloads("near-1");
    const was = await everything();
    delete trails["near-1"];
    expect(await settleMissing("near-1")).toBe("unlisted");
    expect(await everything()).toEqual({ ...was, rows: [{ ...was.rows[0], unlisted: true }] });
    expect(entry(1)).toMatchObject({ state: "ready", unlisted: true });
  });

  const proofs: [string, () => Response][] = [
    ["can't be reached", () => { throw new TypeError("Failed to fetch"); }],
    ["is an error, whatever it says", () => Response.json(wholeList(), { status: 503 })],
    ["is a page, not a list", () => new Response("<html>Not found</html>")],
    ["is cut short", () => new Response(JSON.stringify(wholeList()).slice(0, -50))],
    ["is empty", () => Response.json({ type: "FeatureCollection", features: [] })],
    ["is far too short", () => Response.json(wholeList(20))],
    ["has an entry that can't be read", () => Response.json({ ...wholeList(), features: [...wholeList().features, { type: "Feature", properties: {} }] })],
  ];
  it.each(proofs)("changes nothing when the list %s", async (_name, answer) => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const { settleMissing } = await withDownloads("near-1");
    const was = await everything();
    delete trails["near-1"];
    list = answer;
    expect(await settleMissing("near-1")).toBe("unknown");
    expect(await everything()).toEqual(was);
    expect(entry(1)?.unlisted).toBeUndefined();
  });

  it("changes nothing when the list still has the trail where it was", async () => {
    const { settleMissing } = await withDownloads("near-1");
    const was = await everything();
    expect(await settleMissing("near-1")).toBe("unknown");
    expect(await everything()).toEqual(was);
  });

  it("a move that fails changes nothing", async () => {
    const { settleMissing } = await withDownloads("near-1");
    const was = await everything();
    rename();
    before = (what) => { if (what === "/trails/new-name-1") noSignal(); };
    expect(await settleMissing("near-1")).toBe("unknown");
    expect(await everything()).toEqual(was);
  });

  it("asks for nothing about a trail that isn't downloaded", async () => {
    const { settleMissing } = await withDownloads("near-1");
    expect(await settleMissing("gone-9")).toBe("unknown");
    expect(asked).toEqual([]);
  });

  it("deleted meanwhile: it doesn't come back", async () => {
    const { downloads, settleMissing } = await withDownloads("near-1");
    delete trails["near-1"];
    before = async () => { await downloads.remove(1); };
    expect(await settleMissing("near-1")).toBe("unknown");
    expect(await db.downloads.count()).toBe(0);
    expect(entries()).toEqual([]);
  });
});

describe("a trail that's gone", () => {
  beforeEach(() => void vi.spyOn(console, "error").mockImplementation(() => {}));

  it("found by a refresh: it's unlisted, kept whole, and never asked for again", async () => {
    const t = await withDownloads("near-1");
    const tiles = await storedTiles();
    delete trails["near-1"];
    clock += 25 * HOUR;
    version = "v2";
    await t.keepUp();
    expect(entry(1)).toMatchObject({ state: "ready", unlisted: true }); // a newer map it can't have isn't offered
    asked = [];
    for (const day of [1, 2]) {
      clock += day * 25 * HOUR;
      await tab().keepUp();
      await t.updateMap();
      await t.updateMap(1);
    }
    expect(asked).toEqual([]);
    expect(await storedTiles()).toEqual(tiles);
    expect(page("near-1")).toContain("release-one");
    expect(entry(1)).toMatchObject({ state: "ready", unlisted: true });
  });

  it("a refresh for another trail doesn't offer it a newer map", async () => {
    const t = await withDownloads("near-1", "far-3");
    delete trails["near-1"];
    await t.settleMissing("near-1");
    clock += 25 * HOUR;
    version = "v2";
    await t.refresh();
    expect(entries().map((e) => e.state)).toEqual(["ready", "newer-map"]);
  });

  it("found by a repair: it stays, broken and unlisted, and isn't asked for every day", async () => {
    const t = await withDownloads("near-1");
    delete trails["near-1"];
    await db.tiles.delete(lostTile());
    const tiles = await storedTiles();
    await t.keepUp();
    expect(entry(1)).toEqual({ osmId: 1, slug: "near-1", state: "broken", unlisted: true, bytes: (await row(1))?.active?.bytes });
    asked = [];
    clock += 25 * HOUR;
    await tab().keepUp();
    expect(asked).toEqual([]);
    expect(await storedTiles()).toEqual(tiles);
  });

  it("found by a map update that had stopped partway: the update is dropped, the copy kept", async () => {
    const t = await withDownloads("near-1");
    const tiles = await storedTiles();
    version = "v2";
    await db.downloads.update(1, { newerMap: true });
    before = (what) => { if (what.includes("v2-terrain|terrain|1")) noSignal(); };
    await t.updateMap(1);
    expect((await row(1))?.pending).toBeDefined();
    nav.onLine = true;
    before = () => {};
    delete trails["near-1"];
    await t.updateMap(1);
    expect(await row(1)).toMatchObject({ unlisted: true });
    asked = [];
    await tab().keepUp();
    expect(asked).toEqual([]);
    expect((await row(1))?.pending).toBeUndefined();
    expect(await storedTiles()).toEqual(tiles);
    expect(entry(1)).toEqual({ osmId: 1, slug: "near-1", state: "ready", unlisted: true, bytes: (await row(1))?.active?.bytes });
  });

  it("an update that was already whole is put in place, and the trail is still unlisted", async () => {
    const t = await withDownloads("near-1");
    version = "v2";
    await db.downloads.update(1, { newerMap: true });
    const { put } = store(PAGES);
    store(PAGES).put = async () => { throw new DOMException("full", "QuotaExceededError"); };
    await t.updateMap(1);
    store(PAGES).put = put;
    const tiles = keysOf("near-1", "v2");
    delete trails["near-1"];
    expect(await t.settleMissing("near-1")).toBe("unlisted");
    await t.downloads.resume();
    expect(await storedTiles()).toEqual(tiles);
    expect(entry(1)).toMatchObject({ state: "ready", unlisted: true });
  });

  it("renamed, found by a refresh: it moves and is refreshed", async () => {
    const { refresh } = await withDownloads("near-1");
    trails["new-name-1"] = trails["near-1"] ?? { osmId: 1, line: [] };
    delete trails["near-1"];
    clock += 25 * HOUR;
    await refresh();
    expect(await row(1)).toMatchObject({ slug: "new-name-1", active: { at: clock } });
    expect((await row(1))?.unlisted).toBeUndefined();
    expect(held(PAGES)).toEqual(["/trails/new-name-1"]);
  });

  it("listed again and downloaded again by hand, it's no longer unlisted", async () => {
    const { downloads, settleMissing } = await withDownloads("near-1");
    const trail = trails["near-1"];
    delete trails["near-1"];
    await settleMissing("near-1");
    if (trail) trails["near-1"] = trail;
    const d = await row(1);
    if (d) await downloads.run(d, { map: false });
    expect(entry(1)).toMatchObject({ state: "ready" });
    expect(entry(1)?.unlisted).toBeUndefined();
  });
});

describe("keeping up when the app opens", () => {
  it("checks, then carries on, then refreshes", async () => {
    trails["old-4"] = { osmId: 4, line: [[149.9, -34.2], [149.905, -34.2]] };
    const { downloads, keepUp } = await withDownloads("old-4", "near-1");
    clock += 25 * HOUR;
    before = (what) => { if (what.includes("|")) noSignal(); };
    await downloads.add("far-3");
    before = () => {};
    nav.onLine = true;
    await db.tiles.delete(keysOf("near-1", "v1").find((key) => key.includes("|14/")) ?? ""); // only that trail's
    asked = [];
    await keepUp();
    expect(asked.filter((a) => a.startsWith("/v1/"))).toEqual(["/v1/trails/near-1", "/v1/trails/far-3", "/v1/trails/old-4"]);
    expect(entries().map((e) => e.state)).toEqual(["ready", "ready", "ready"]);
  });

  /** A first download that stopped with some of its tiles stored. */
  async function unfinished() {
    const { downloads } = tab();
    before = (what) => { if (askedTiles().length > 20 && what.includes("|")) noSignal(); };
    await downloads.add("near-1");
    before = () => {};
    nav.onLine = true;
    return storedTiles();
  }

  it("an unfinished download of a trail that was renamed carries on at the new address", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const had = await unfinished();
    trails["new-name-1"] = trails["near-1"] ?? { osmId: 1, line: [] };
    delete trails["near-1"];
    asked = [];
    before = (what) => { if (askedTiles().length > 5 && what.includes("|")) noSignal(); };
    await tab().keepUp(); // stops again, but it has its new address by now
    before = () => {};
    nav.onLine = true;
    expect(entry(1)).toMatchObject({ slug: "new-name-1", state: "paused" });
    await tab().keepUp();
    expect(entry(1)).toMatchObject({ slug: "new-name-1", state: "ready" });
    expect(asked.filter((a) => a === "/v1/trails/near-1")).toHaveLength(1);
    expect(askedTiles().filter((key) => had.includes(key))).toEqual([]);
    expect(held(PAGES)).toEqual(["/trails/new-name-1"]);
  });

  it("an unfinished download of a trail that's gone is settled, then never asked for", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    await unfinished();
    delete trails["near-1"];
    await tab().keepUp();
    expect(entry(1)).toMatchObject({ state: "failed", unlisted: true });
    asked = [];
    clock += 25 * HOUR;
    await tab().keepUp();
    expect(asked).toEqual([]);
    expect(await db.downloads.count()).toBe(1);
  });

  it("clears everything first if the account was deleted, and asks for nothing", async () => {
    const { keepUp } = await withDownloads("near-1");
    await db.tiles.delete(lostTile()); // it would be repaired
    localStorage.setItem("ta-downloads-clear", String(clock));
    localStorage.removeItem("ta-downloads"); // the mark alone is enough to be looked after
    expect(hasDownloads()).toBe(true);
    await keepUp();
    expect(await everything()).toEqual({ rows: [], tiles: [], headers: [], caches: [[], [], []] });
    expect(asked).toEqual([]);
    expect(hasDownloads()).toBe(false);
  });

  it("a removal of the last download that was cut off is finished the next time", async () => {
    const { downloads } = await withDownloads("near-1");
    expect(hasDownloads()).toBe(true);
    const clear = vi.spyOn(db.tiles, "bulkDelete").mockImplementation((() => new Promise(() => {})) as never);
    void downloads.remove(1);
    await vi.waitFor(() => expect(clear).toHaveBeenCalled());
    expect(entries()).toEqual([]);
    expect(hasDownloads()).toBe(true); // so the app still looks
    clear.mockRestore();
    locks = lockManager(); // the app was closed
    await tab().keepUp();
    expect(await storedTiles()).toEqual([]);
    expect(await db.headers.count()).toBe(0);
    expect([held(PAGES), held(APP_FILES), held(MAP_ASSETS)]).toEqual([[], [], []]);
    expect(hasDownloads()).toBe(false);
  });
});

describe("a phone that can't be read", () => {
  beforeEach(() => void vi.spyOn(console, "error").mockImplementation(() => {}));
  /** Every read fails, as when the browser can't open its database. */
  const breaks = () => db.close();
  const failing = () => Promise.reject(new DOMException("x", "UnknownError")) as never;

  it.each(["check", "keepUp"] as const)("%s says no copy works, keeps the list, and puts it right once it can be read", async (what) => {
    const t = await withDownloads("near-1", "far-3");
    await t.downloads.mark((await row(3)) as Download, () => ({ newerMap: true }));
    expect(entries().map((e) => e.state)).toEqual(["ready", "newer-map"]);
    const was = await everything();
    breaks();
    await t[what]();
    expect(entries()).toMatchObject([{ osmId: 1, slug: "near-1", state: "broken" }, { osmId: 3, slug: "far-3", state: "broken" }]);
    expect(hasDownloads()).toBe(true); // so the keeper looks again
    await db.open();
    expect(await everything()).toEqual(was);
    await t[what]();
    expect(entries().map((e) => e.state)).toEqual(["ready", "newer-map"]);
    expect(await everything()).toEqual(was);
    expect(asked).toEqual([]);
  });

  it.each([
    ["the tiles", () => vi.spyOn(db.tiles, "where").mockImplementation(() => { throw new DOMException("x", "UnknownError"); })],
    ["the map files' headers", () => vi.spyOn(db.headers, "bulkGet").mockImplementation(failing)],
    ["the kept files", () => vi.spyOn(store(MAP_ASSETS), "keys").mockImplementation(failing)],
  ])("%s alone can't be read: that isn't ready either, though the list of downloads can be", async (_name, fail) => {
    const { keepUp } = await withDownloads("near-1");
    const fault = fail();
    await keepUp();
    expect(entry(1)?.state).toBe("broken");
    expect((await row(1))?.broken).toBeUndefined();
    fault.mockRestore();
    await keepUp();
    expect(entry(1)?.state).toBe("ready");
  });

  it("what isn't called working stays as it is", async () => {
    const { check } = await withDownloads("near-1");
    const states = ["waiting", "downloading", "updating", "paused", "failed", "no-room", "ready", "newer-map", "broken"] as const;
    publish(states.map((state, i) => ({ osmId: i, slug: `t-${i}`, state })));
    breaks();
    await check();
    expect(entries().map((e) => e.state)).toEqual(["waiting", "downloading", "broken", "paused", "failed", "no-room", "broken", "broken", "broken"]);
  });

  it("a phone that has been emptied still clears the list", async () => {
    const { check } = await withDownloads("near-1");
    await Promise.all([db.downloads.clear(), db.tiles.clear(), db.headers.clear()]);
    stores.clear();
    await check();
    expect(entries()).toEqual([]);
    expect(stores.size).toBe(0); // looking makes nothing
  });

  it("a trail downloaded after the fault passed is ready", async () => {
    const { downloads, check } = await withDownloads("near-1");
    breaks();
    await check();
    await db.open();
    await downloads.add("far-3");
    expect(entry(3)?.state).toBe("ready");
  });
});

describe("when the app looks after its downloads", () => {
  let page: EventTarget & { readyState: string; visibilityState: string };
  let idle: (() => void)[];
  let runs: number;
  let work: Promise<void>[];
  /** Another tab's download, that everything here waits for. */
  let blocked: boolean;
  let stop: () => void;
  beforeEach(() => {
    page = Object.assign(new EventTarget(), { readyState: "loading", visibilityState: "visible" });
    idle = [];
    runs = 0;
    work = [];
    blocked = false;
    stop = () => {};
    vi.stubGlobal("document", page);
    vi.stubGlobal("indexedDB", {}); // these two are only looked for, before anything is loaded
    Object.assign(nav, { locks: {} });
    vi.spyOn(Date, "now").mockImplementation(() => clock);
    Object.assign(window, { requestIdleCallback: (cb: () => void) => idle.push(cb) });
  });
  afterEach(() => stop());
  /** Waits for what was started, and for anything that starts because of it. */
  const settled = async () => {
    for (let i = 0; i < 50; i++) await new Promise((next) => setImmediate(next));
    const count = work.length;
    if (blocked) return;
    await Promise.all(work);
    await new Promise((next) => setImmediate(next));
    if (work.length > count) await settled();
  };
  /** Opens a page: the keeper starts with a real tab's upkeep behind it. */
  async function open() {
    const { keepUp } = tab();
    const counted = () => {
      runs++;
      const run = keepUp();
      work.push(run);
      return run;
    };
    stop = keepDownloads(async () => ({ keepUp: counted }));
    window.dispatchEvent(new Event("load"));
    for (const cb of idle.splice(0)) cb();
    await settled();
  }
  const comesOnline = async () => {
    nav.onLine = true;
    window.dispatchEvent(new Event("online"));
    await settled();
  };
  const comesToFront = async (state = "visible") => {
    page.visibilityState = state;
    page.dispatchEvent(new Event("visibilitychange"));
    await settled();
  };

  it("not before the page has loaded and is idle, and not at all without downloads", async () => {
    await withDownloads("near-1");
    const { keepUp } = tab();
    const load = vi.fn(async () => ({ keepUp }));
    stop = keepDownloads(load);
    await comesToFront();
    await comesOnline();
    window.dispatchEvent(new Event("load"));
    await settled();
    expect(load).not.toHaveBeenCalled();
    publish([]);
    for (const cb of idle.splice(0)) cb();
    await comesOnline();
    expect(load).not.toHaveBeenCalled();
  });

  it("a copy found broken with no signal is repaired as soon as it comes back", async () => {
    await withDownloads("near-1");
    await db.tiles.delete(lostTile());
    nav.onLine = false;
    await open();
    expect(entry(1)?.state).toBe("broken");
    await comesOnline();
    expect(askedTiles()).toEqual([lostTile()]);
    expect(entry(1)?.state).toBe("ready");
  });

  it("when the app comes back to the front, at most once an hour", async () => {
    await withDownloads("near-1");
    await open();
    await db.tiles.delete(lostTile());
    clock += HOUR - 1;
    await comesToFront();
    expect([runs, asked]).toEqual([1, []]);
    clock += 1;
    await comesToFront("hidden");
    expect(runs).toBe(1);
    await comesToFront();
    expect(askedTiles()).toEqual([lostTile()]);
    await comesToFront();
    expect(runs).toBe(2);
    await comesOnline(); // not limited by the hour
    expect(runs).toBe(3);
    clock += HOUR - 1;
    await comesToFront(); // counted from the last time, whatever started it
    expect(runs).toBe(3);
  });

  it("never twice at once: signal that comes back meanwhile is looked at after", async () => {
    await withDownloads("near-1");
    let letGo = () => {};
    void locks.request("trailaroo-downloads", () => new Promise<void>((done) => { letGo = done; })); // another tab is downloading
    blocked = true;
    await open();
    await comesOnline();
    await comesOnline();
    expect(runs).toBe(1);
    letGo();
    blocked = false;
    await settled();
    expect(runs).toBe(2);
  });

  it("coming to the front while it runs adds nothing", async () => {
    await withDownloads("near-1");
    let letGo = () => {};
    void locks.request("trailaroo-downloads", () => new Promise<void>((done) => { letGo = done; }));
    blocked = true;
    await open();
    clock += 2 * HOUR;
    await comesToFront();
    letGo();
    blocked = false;
    await settled();
    expect(runs).toBe(1);
  });

  it("stopped before it began, or while it runs, it doesn't start again", async () => {
    await withDownloads("near-1");
    stop = keepDownloads(async () => ({ keepUp: async () => { runs++; } }));
    window.dispatchEvent(new Event("load"));
    stop();
    for (const cb of idle.splice(0)) cb();
    await settled();
    expect(runs).toBe(0);
    let letGo = () => {};
    void locks.request("trailaroo-downloads", () => new Promise<void>((done) => { letGo = done; }));
    blocked = true;
    await open();
    await comesOnline();
    stop();
    letGo();
    blocked = false;
    await settled();
    expect(runs).toBe(1);
  });

  it("not once it's stopped", async () => {
    await withDownloads("near-1");
    await open();
    stop();
    clock += 2 * HOUR;
    await comesToFront();
    await comesOnline();
    expect(runs).toBe(1);
  });
});
