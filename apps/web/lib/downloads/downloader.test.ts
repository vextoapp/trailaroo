import "fake-indexeddb/auto"; // before Dexie, which looks for IndexedDB as it loads
import type { Position } from "@trailaroo/core/client";
import { CORRIDOR_M, type Tile, tilesAround } from "@trailaroo/core/tile-cover";
import Dexie from "dexie";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { clearMark, setClearMark } from "./clear-mark";
import { type Download, type DownloadsDb, headerKey, MAX_ZOOM, type MapFile, openDownloads, tileKey } from "./db";
import { createDownloads } from "./downloader";
import { type DownloadState, type Entry, entries, hasDownloads, subscribe } from "./index-store";
import { MapChanged, type MapSource } from "./map-source";
import { APP_FILES, MAP_ASSETS, MAP_FILES, PAGES } from "./page-pack";

const ORIGIN = "https://app.example";
const PRECACHE = "serwist-precache-v2-https://app.example/";
const chunk = (build: string) => `/_next/static/chunks/${build}.js`;
const manifest = (build: string) => `/_next/static/${build}/_buildManifest.js`;
const PHOTO = "photos/1-aaaaaaaa.jpg";
const MB = 1_000_000;

const HERE: Position = [149.13, -35.28];
/** Two trails near enough to share most of their tiles, and one far from both. */
const TRAILS: Record<string, { osmId: number; line: Position[]; photos: string[] }> = {
  "near-1": { osmId: 1, line: [HERE, [149.135, -35.28]], photos: [PHOTO] },
  "beside-2": { osmId: 2, line: [[149.17, -35.28], [149.175, -35.28]], photos: [] },
  "far-3": { osmId: 3, line: [[150.31, -33.71], [150.315, -33.71]], photos: [] },
};
const tilesOf = (slug: string, file: MapFile): Tile[] => tilesAround([TRAILS[slug]?.line ?? []], CORRIDOR_M, MAX_ZOOM[file]);
const keysOf = (slug: string, version: string) =>
  (["basemap", "terrain"] as const).flatMap((file) => tilesOf(slug, file).map((tile) => tileKey(`${version}-${file}`, file, tile))).sort();

/** Cache Storage in memory: what the code under test calls, and no more. Holds text, not Responses: Node can lose a cloned body. */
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
/** Puts one release's app files on the phone, as Serwist does. */
function install(build: string) {
  store(PRECACHE).files.clear();
  for (const url of [chunk(build), manifest(build)]) store(PRECACHE).files.set(ORIGIN + url, "12345");
}

/** The server. `asked` is every request made, map tiles by their key. */
let asked: string[];
let build: string;
/** The map files' version on the server. */
let version: string;
/** Called before each request is answered; what it throws, the request fails with. */
let before: (what: string) => unknown;
const ask = async (what: string, signal?: AbortSignal | null) => {
  asked.push(what);
  await before(what);
  signal?.throwIfAborted();
};
const askedTiles = () => asked.filter((a) => /\|\d/.test(a));

const network = async (url: string, init?: RequestInit): Promise<Response> => {
  await ask(url, init?.signal);
  const slug = url.split("/").at(-1) ?? "";
  if (url.startsWith("/v1/trails/")) {
    const trail = TRAILS[slug];
    if (!trail) return new Response("", { status: 404 });
    return Response.json({ osmId: trail.osmId, slug, name: `Trail ${trail.osmId}`, lines: [trail.line], lengthM: 450, start: trail.line[0], photos: trail.photos.map((file) => ({ file, title: "x" })) });
  }
  if (url.startsWith("/trails/")) return new Response(`<html>${slug} <link href="${chunk(build)}"/> ${build}`);
  return new Response("body");
};
/** A tile that isn't in the source, as open sea. */
const isSea = (file: MapFile, [z, x]: Tile) => file === "basemap" && z === 14 && x % 5 === 0;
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
        return isSea(file, [z, x, y]) ? undefined : { data: new TextEncoder().encode(version).buffer };
      },
    };
  },
};

/** Web Locks for every tab: one holder at a time, in order. */
function lockManager() {
  let last: Promise<unknown> = Promise.resolve();
  return {
    request: <T>(_name: string, fn: () => Promise<T>): Promise<T> => {
      const turn = last.then(fn);
      last = turn.catch(() => {});
      return turn;
    },
  };
}

let n = 0;
let db: DownloadsDb;
let free: number;
let locks: ReturnType<typeof lockManager>;
let nav: { onLine: boolean; serviceWorker: EventTarget & { controller?: EventTarget & { state: string }; ready: Promise<unknown>; getRegistration: () => Promise<unknown> } };
let updated: ReturnType<typeof vi.fn<() => void>>;
let persist: ReturnType<typeof vi.fn<() => boolean>>;
let states: DownloadState[];
/** One tab's downloader. */
const tab = () => createDownloads({ db, map, locks, storage: { estimate: async () => ({ quota: 1000 * MB, usage: 1000 * MB - free }), persist: async () => persist() } });

const row = (osmId: number) => db.downloads.get(osmId) as Promise<Download | undefined>;
const entry = (osmId: number): Entry | undefined => entries().find((e) => e.osmId === osmId);
const storedTiles = async () => (await db.tiles.toCollection().primaryKeys()).sort();
const noSignal = () => {
  nav.onLine = false;
  throw new TypeError("Failed to fetch");
};
/** Calls `then` on the tile request after `count` of them. */
const afterTiles = (count: number, then: (what: string) => unknown) => (what: string) => (/\|\d/.test(what) && askedTiles().length > count ? then(what) : undefined);
/** Everything a finished download must have, checked in the database and the caches rather than in its state. */
async function expectWhole(slug: string, at = version, release = build) {
  const d = await row(TRAILS[slug]?.osmId ?? 0);
  expect(d?.active).toMatchObject({ basemap: `${at}-basemap`, terrain: `${at}-terrain`, trail: { slug } });
  expect(d?.active?.tiles.toSorted()).toEqual(keysOf(slug, at));
  expect(await storedTiles()).toEqual(expect.arrayContaining(keysOf(slug, at)));
  for (const file of ["basemap", "terrain"] as const) expect(await db.headers.get(headerKey(`${at}-${file}`, file))).toMatchObject({ minzoom: 0, maxzoom: MAX_ZOOM[file], bounds: [148, -36, 151, -33] });
  expect(await (await store(PAGES).match(`/trails/${slug}`))?.text()).toContain(release);
  expect(held(APP_FILES)).toEqual(expect.arrayContaining([chunk(release), manifest(release)]));
  expect(held(MAP_ASSETS)).toEqual(expect.arrayContaining([...MAP_FILES]));
}
async function expectNothingKept() {
  expect(await storedTiles()).toEqual([]);
  expect(await db.headers.count()).toBe(0);
  expect([held(PAGES), held(APP_FILES), held(MAP_ASSETS)]).toEqual([[], [], []]);
}
/** Lets pending work finish without moving the clock. */
const idle = async () => {
  for (let i = 0; i < 100; i++) await new Promise((done) => setImmediate(done));
};
/** Runs `work` to its end, moving the clock on whenever it waits. */
async function through<T>(work: Promise<T>): Promise<T> {
  let done = false;
  const settled = work.finally(() => { done = true; });
  settled.catch(() => {});
  while (!done) {
    await idle();
    if (!done) await vi.advanceTimersByTimeAsync(1000);
  }
  return settled;
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  stores = new Map();
  asked = [];
  build = "release-one";
  version = "v1";
  before = () => {};
  free = 500 * MB;
  db = openDownloads(`d${n++}`);
  locks = lockManager();
  updated = vi.fn<() => void>();
  persist = vi.fn(() => true);
  states = [];
  const registration = { active: {}, update: async () => updated() };
  nav = { onLine: true, serviceWorker: Object.assign(new EventTarget(), { ready: Promise.resolve(registration), getRegistration: async () => registration }) };
  const kept = new Map<string, string>();
  vi.stubGlobal("window", new EventTarget());
  vi.stubGlobal("localStorage", { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => kept.set(k, v), removeItem: (k: string) => kept.delete(k) });
  vi.stubGlobal("location", { origin: ORIGIN });
  vi.stubGlobal("navigator", nav);
  vi.stubGlobal("fetch", network);
  vi.stubGlobal("caches", { open: async (name: string) => store(name), keys: async () => [...stores.keys()] });
  install(build);
  subscribe(() => {
    const state = entry(1)?.state;
    if (state && state !== states.at(-1)) states.push(state);
  });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  db.close();
});

describe("downloading a trail", () => {
  it("stores every required piece, then says ready", async () => {
    const seen: (DownloadState | undefined)[] = [];
    before = () => void seen.push(entry(1)?.state);
    await tab().add("near-1");
    expect(new Set(seen)).toEqual(new Set(["downloading"])); // at every request, the last included
    expect(states).toEqual(["waiting", "downloading", "ready"]);
    await expectWhole("near-1");
    const d = await row(1);
    expect(d?.pending).toBeUndefined();
    expect(d).toMatchObject({ slug: "near-1", name: "Trail 1" });
    expect(d?.active?.trail).toEqual({ slug: "near-1", name: "Trail 1", lines: [TRAILS["near-1"]?.line], lengthM: 450, start: HERE });
    expect(entry(1)).toEqual({ osmId: 1, slug: "near-1", state: "ready", bytes: d?.active?.bytes });
  });

  it("records a tile the source doesn't have as empty, and counts what was stored", async () => {
    await tab().add("near-1");
    const sea = tilesOf("near-1", "basemap").filter((t) => isSea("basemap", t));
    expect(sea.length).toBeGreaterThan(0);
    for (const tile of sea) expect((await db.tiles.get(tileKey("v1-basemap", "basemap", tile)))?.data.byteLength).toBe(0);
    const page = await (await store(PAGES).match("/trails/near-1"))?.text();
    const tiles = keysOf("near-1", "v1").length - sea.length;
    expect((await row(1))?.active?.bytes).toBe(tiles * 2 + 2 * 5 + (MAP_FILES.length + 1) * 4 + (page?.length ?? 0));
  });

  it("never makes more than six requests at once", async () => {
    let open = 0;
    let most = 0;
    before = async () => {
      most = Math.max(most, ++open);
      await new Promise((done) => setImmediate(done));
      open--;
    };
    await tab().add("near-1");
    expect(most).toBe(6);
  });

  it("shows how far it has got, never going back even after a failure, and never 100% before it's ready", async () => {
    let failed = false;
    before = () => {
      if (failed || askedTiles().length !== 40) return;
      failed = true;
      throw new Error("HTTP 503");
    };
    const percents: number[] = [];
    subscribe(() => {
      const { progress } = JSON.parse(localStorage.getItem("ta-downloads") ?? "{}");
      if (progress) percents.push(progress.percent);
    });
    await through(tab().add("near-1"));
    expect(failed).toBe(true);
    expect(percents).toEqual(percents.toSorted((a, b) => a - b));
    expect(new Set(percents).size).toBeGreaterThan(10);
    expect(percents.at(-1)).toBe(99);
  });

  it("reads the whole list only when a state changes, not at each step", async () => {
    const read = vi.spyOn(db.downloads, "toArray");
    let steps = 0;
    subscribe(() => { steps++; });
    await tab().add("near-1");
    expect(steps).toBeGreaterThan(40);
    expect(read.mock.calls.length).toBeLessThan(10);
  });

  it("photos that fail don't block ready", async () => {
    before = (what) => { if (what.endsWith(PHOTO)) throw new TypeError("Failed to fetch"); };
    await tab().add("near-1");
    expect(entry(1)?.state).toBe("ready");
    expect(held(MAP_ASSETS)).toEqual([...MAP_FILES].sort());
  });

  it("keeps the photos it can, and refreshes the weather and alerts once", async () => {
    before = (what) => { if (what.startsWith("/weather/") || what.startsWith("/conditions/")) throw new TypeError("Failed to fetch"); };
    await tab().add("near-1");
    expect(entry(1)?.state).toBe("ready");
    expect((await row(1))?.active?.files.filter((f) => f.endsWith(PHOTO))).toHaveLength(1);
    expect(asked.filter((a) => /^\/(weather|conditions)\//.test(a)).sort()).toEqual(["/conditions/alerts.json", "/weather/-353_1491"]);
  });

  it("asks the browser to protect storage for the first download only", async () => {
    persist.mockImplementation(() => { throw new Error("no"); });
    const downloads = tab();
    await downloads.add("near-1");
    await downloads.add("far-3");
    expect(persist).toHaveBeenCalledTimes(1);
    expect(entry(3)?.state).toBe("ready");
  });

  it("asks for nothing when the trail is already here", async () => {
    const downloads = tab();
    await downloads.add("near-1");
    asked = [];
    await downloads.add("near-1");
    expect(asked).toEqual([]);
    expect(entry(1)?.state).toBe("ready");
  });

  it("a trail that isn't listed fails at once", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    await tab().add("gone-9");
    expect(entry(9)?.state).toBe("failed");
    expect(asked).toEqual(["/v1/trails/gone-9"]);
  });
});

describe("stopping and carrying on", () => {
  it("a dropped connection pauses, and resuming fetches only what's missing", async () => {
    before = afterTiles(20, noSignal);
    const downloads = tab();
    await downloads.add("near-1");
    expect(entry(1)?.state).toBe("paused");
    expect((await row(1))?.active).toBeUndefined();
    const first = askedTiles().slice(0, 20);
    expect(await storedTiles()).toEqual(first.toSorted());
    before = () => {};
    nav.onLine = true;
    asked = [];
    await downloads.resume();
    expect(entry(1)?.state).toBe("ready");
    expect(askedTiles().filter((key) => first.includes(key))).toEqual([]);
    expect(asked.filter((a) => a.startsWith("/map/"))).toEqual([]);
    await expectWhole("near-1");
  });

  it("with no signal from the start it pauses, and carries on later", async () => {
    before = noSignal;
    const downloads = tab();
    await downloads.add("near-1");
    expect(entry(1)?.state).toBe("paused");
    before = () => {};
    nav.onLine = true;
    await downloads.resume();
    await expectWhole("near-1");
  });

  it("three failures in a row with signal is failed, not paused", async () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    before = afterTiles(0, () => { throw new Error("HTTP 503"); });
    await through(tab().add("near-1"));
    expect(entry(1)?.state).toBe("failed");
    expect(asked.filter((a) => a.startsWith("/v1/trails/"))).toHaveLength(3);
    expect(logged).toHaveBeenCalledTimes(1);
  });

  it("failures with progress between them don't add up", async () => {
    const failAt = new Set([10, 20, 30, 40, 50]);
    before = () => { if (failAt.delete(askedTiles().length)) throw new Error("HTTP 503"); };
    await through(tab().add("near-1"));
    expect(failAt.size).toBe(0);
    expect(entry(1)?.state).toBe("ready");
  });

  it("a request that never answers counts as a failure", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    before = () => new Promise(() => {});
    await through(tab().add("near-1"));
    expect(entry(1)?.state).toBe("failed");
  });

  it("the map file changes partway", async () => {
    before = afterTiles(10, () => { version = "v2"; });
    await tab().add("near-1");
    expect(entry(1)?.state).toBe("ready");
    await expectWhole("near-1", "v2");
    expect(await storedTiles()).toEqual(keysOf("near-1", "v2"));
    expect(await db.headers.count()).toBe(2);
  });

  it("a map file that never stops changing is given up on", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    let flips = 0;
    before = (what) => { if (/\|\d/.test(what) && askedTiles().length % 10 === 0) version = `flip${++flips}`; };
    await through(tab().add("near-1"));
    expect(entry(1)?.state).toBe("failed");
  });
});

describe("room on the phone", () => {
  it("no room before starting", async () => {
    free = 49 * MB;
    await tab().add("near-1");
    expect(entry(1)?.state).toBe("no-room");
    expect(asked).toEqual([]);
    await expectNothingKept();
    free = 51 * MB;
    await tab().add("near-1");
    expect(entry(1)?.state).toBe("ready");
  });

  it("room runs out partway", async () => {
    const downloads = tab();
    await downloads.add("beside-2");
    const theirs = await storedTiles();
    const put = db.tiles.put.bind(db.tiles);
    let writes = 0;
    vi.spyOn(db.tiles, "put").mockImplementation((tile) => {
      if (++writes > 10) throw new DOMException("full", "QuotaExceededError");
      return put(tile);
    });
    await downloads.add("near-1");
    expect(entry(1)?.state).toBe("no-room");
    expect((await row(1))?.pending).toBeUndefined();
    expect(await storedTiles()).toEqual(theirs);
    expect(held(PAGES)).toEqual(["/trails/beside-2"]);
    await expectWhole("beside-2");
    vi.restoreAllMocks();
    asked = [];
    await downloads.resume(); // it waits to be asked
    expect(asked).toEqual([]);
    await downloads.add("near-1");
    await expectWhole("near-1");
  });
});

describe("room, at the edges", () => {
  it("a browser that can't say how much room there is still downloads", async () => {
    const storage = { persist: async () => true } as unknown as StorageManager;
    await createDownloads({ db, map, locks, storage }).add("near-1");
    expect(entry(1)?.state).toBe("ready");
  });

  it("a first download waiting for its page that loses a tile is never ready without it", async () => {
    const put = store(PAGES).put;
    store(PAGES).put = async () => { throw new DOMException("full", "QuotaExceededError"); };
    await tab().add("near-1");
    store(PAGES).put = put;
    const lost = keysOf("near-1", "v1")[0] ?? "";
    await db.tiles.delete(lost);
    states = [];
    before = noSignal;
    await tab().resume();
    expect((await row(1))?.active).toBeUndefined();
    expect(entry(1)?.state).toBe("paused");
    expect(states).not.toContain("ready");
    before = () => {};
    nav.onLine = true;
    asked = [];
    await tab().resume();
    expect(askedTiles()).toEqual([lost]);
    expect(entry(1)?.state).toBe("ready");
    await expectWhole("near-1");
  });

  it("an update waiting for its page that loses a tile leaves the old copy in use until it's back", async () => {
    const downloads = tab();
    await downloads.add("near-1");
    const d = await row(1);
    if (!d) throw new Error("not stored");
    version = "v2";
    const put = store(PAGES).put;
    store(PAGES).put = async () => { throw new DOMException("full", "QuotaExceededError"); };
    await downloads.run(d, { map: true });
    store(PAGES).put = put;
    await db.tiles.delete(keysOf("near-1", "v2")[0] ?? "");
    before = noSignal;
    await downloads.resume();
    await expectWhole("near-1", "v1");
    expect(entry(1)).toMatchObject({ state: "ready", stopped: "paused" });
    before = () => {};
    nav.onLine = true;
    await downloads.resume();
    await expectWhole("near-1", "v2");
  });

  it("with no room for the page itself, an update waits whole, and the old copy still works", async () => {
    const downloads = tab();
    await downloads.add("near-1");
    const d = await row(1);
    if (!d) throw new Error("not stored");
    version = "v2";
    const put = store(PAGES).put;
    store(PAGES).put = async () => { throw new DOMException("full", "QuotaExceededError"); };
    await downloads.run(d, { map: true });
    expect(entry(1)).toMatchObject({ state: "ready", stopped: "no-room" });
    await expectWhole("near-1", "v1");
    store(PAGES).put = put;
    before = noSignal;
    free = 49 * MB; // too little to start a download, but enough to finish this one
    await downloads.resume();
    await expectWhole("near-1", "v2");
    expect(entry(1)).toEqual({ osmId: 1, slug: "near-1", state: "ready", bytes: (await row(1))?.active?.bytes });
  });
});

describe("a full phone, where even the download's own row may not fit", () => {
  /** After `count` more tiles nothing more can be written, until some are deleted if `frees`. Returns the way to make room. */
  function fillsUp(count: number, frees: boolean) {
    let left = count;
    let full = false;
    const check = () => { if (full) throw new DOMException("full", "QuotaExceededError"); };
    const putTile = db.tiles.put.bind(db.tiles);
    const putRow = db.downloads.put.bind(db.downloads);
    const clear = db.tiles.bulkDelete.bind(db.tiles);
    vi.spyOn(db.tiles, "put").mockImplementation((tile) => {
      if (left-- <= 0) full = true;
      check();
      return putTile(tile);
    });
    vi.spyOn(db.downloads, "put").mockImplementation((d) => {
      check();
      return putRow(d);
    });
    vi.spyOn(db.tiles, "bulkDelete").mockImplementation(((keys: string[]) => {
      if (frees && keys.length > 0) full = false;
      return clear(keys);
    }) as never);
    return () => {
      left = Number.POSITIVE_INFINITY;
      full = false;
    };
  }
  async function withBeside() {
    const downloads = tab();
    await downloads.add("beside-2");
    return { downloads, theirs: await storedTiles() };
  }
  async function toUpdate() {
    const downloads = tab();
    await downloads.add("beside-2");
    await downloads.add("near-1");
    const d = await row(1);
    if (!d) throw new Error("not stored");
    version = "v2";
    return { downloads, d, old: await storedTiles() };
  }

  it("a first download frees its pieces, then says so", async () => {
    const { downloads, theirs } = await withBeside();
    fillsUp(10, true);
    await downloads.add("near-1");
    expect(entry(1)?.state).toBe("no-room");
    expect(await row(1)).toMatchObject({ stop: "no-room" });
    expect((await row(1))?.pending).toBeUndefined();
    expect(await storedTiles()).toEqual(theirs);
    await expectWhole("beside-2");
  });

  it("an update frees only the new pieces, then says so", async () => {
    const { downloads, d, old } = await toUpdate();
    fillsUp(10, true);
    await downloads.run(d, { map: true });
    expect(entry(1)).toMatchObject({ state: "ready", stopped: "no-room" });
    expect(await row(1)).toEqual({ ...d, stop: "no-room" });
    expect(await storedTiles()).toEqual(old);
    await expectWhole("near-1", "v1");
    await expectWhole("beside-2", "v1");
  });

  it.each([["first download", false], ["update", true]])("a %s whose row can never be written still says so and frees its pieces", async (_name, update) => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const { downloads, d, old } = update ? await toUpdate() : { ...(await withBeside()), d: undefined, old: await storedTiles() };
    const makeRoom = fillsUp(10, false);
    await (d ? downloads.run(d, { map: true }) : downloads.add("near-1"));
    const told = update ? { state: "ready", stopped: "no-room" } : { state: "no-room" };
    expect(entry(1)).toMatchObject(told);
    expect(await storedTiles()).toEqual(old);
    expect(await db.headers.count()).toBe(2);
    asked = [];
    await downloads.add("near-1");
    if (update) expect(asked).toEqual([]); // the copy it has works, so there's nothing to add
    expect(entry(1)).toMatchObject(told);
    expect(await storedTiles()).toEqual(old);
    // While it still can't be written, looking again changes nothing and asks for nothing.
    asked = [];
    await downloads.resume();
    expect(entry(1)).toMatchObject(told);
    expect(await storedTiles()).toEqual(old);
    // With room again, it's written down.
    makeRoom();
    await downloads.resume();
    expect(asked).toEqual([]);
    expect((await row(1))?.stop).toBe("no-room");
    expect((await row(1))?.pending).toBeUndefined();
    await expectWhole("beside-2", "v1");
    if (d) await expectWhole("near-1", "v1");
  });

  it("an update that can't even be written down says so", async () => {
    const { downloads, d, old } = await toUpdate();
    fillsUp(0, false);
    expect(() => db.tiles.put({ key: "x", data: new ArrayBuffer(0) })).toThrow("full");
    asked = [];
    await downloads.run(d, { map: true });
    expect(entry(1)).toMatchObject({ state: "ready", stopped: "no-room" });
    expect(asked).toEqual([]);
    expect(await storedTiles()).toEqual(old);
  });

  it("closed before its row could be written: the next resume leaves nothing behind", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const { downloads, theirs } = await withBeside();
    const makeRoom = fillsUp(10, false);
    await downloads.add("near-1");
    makeRoom();
    free = 49 * MB;
    await tab().resume(); // the app opened again
    expect(entry(1)?.state).toBe("no-room");
    expect((await row(1))?.pending).toBeUndefined();
    expect(await storedTiles()).toEqual(theirs);
  });

  it("what one tab couldn't write never clears what another tab has downloaded since", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const downloads = tab();
    const makeRoom = fillsUp(10, false);
    await downloads.add("near-1");
    makeRoom();
    await tab().add("near-1");
    await downloads.resume();
    await expectWhole("near-1");
    expect(entry(1)).toEqual({ osmId: 1, slug: "near-1", state: "ready", bytes: (await row(1))?.active?.bytes });
  });

  it("not even room to begin: it says so, until it's added again or deleted", async () => {
    const downloads = tab();
    const makeRoom = fillsUp(0, false);
    expect(() => db.tiles.put({ key: "x", data: new ArrayBuffer(0) })).toThrow("full"); // it's full from now on
    await downloads.add("near-1");
    expect(entry(1)).toEqual({ osmId: 1, slug: "near-1", state: "no-room" });
    expect(asked).toEqual([]);
    await downloads.remove(1);
    expect(entries()).toEqual([]);
    makeRoom();
    await downloads.add("near-1");
    expect(entry(1)?.state).toBe("ready");
  });

  it.each([["", false], [" downloaded and", true]])("not even room to begin, then%s deleted in another tab: it never comes back", async (_name, downloaded) => {
    const [downloads, other] = [tab(), tab()];
    const makeRoom = fillsUp(0, false);
    expect(() => db.tiles.put({ key: "x", data: new ArrayBuffer(0) })).toThrow("full");
    await downloads.add("near-1");
    expect(entry(1)?.state).toBe("no-room");
    makeRoom();
    if (downloaded) await other.add("near-1");
    await other.remove(1);
    await downloads.resume();
    expect(entries()).toEqual([]);
    expect(await db.downloads.count()).toBe(0);
    await downloads.add("far-3");
    expect(entries().map((e) => e.osmId)).toEqual([3]);
  });

  it("not even room to begin stays said while this tab does other things", async () => {
    const downloads = tab();
    const makeRoom = fillsUp(0, false);
    expect(() => db.tiles.put({ key: "x", data: new ArrayBuffer(0) })).toThrow("full");
    await downloads.add("near-1");
    makeRoom();
    await downloads.add("far-3");
    expect(entry(1)).toEqual({ osmId: 1, slug: "near-1", state: "no-room" });
    expect(await row(1)).toBeUndefined();
  });

  it("what's found out about a copy while its stop can't be written isn't lost", async () => {
    const { downloads, d } = await toUpdate();
    const makeRoom = fillsUp(10, false);
    await downloads.run(d, { map: true });
    makeRoom();
    await db.downloads.update(1, { broken: true, newerMap: true, unlisted: true });
    await downloads.resume();
    expect(await row(1)).toEqual({ ...d, stop: "no-room", broken: true, newerMap: true, unlisted: true });
    expect(entry(1)).toMatchObject({ state: "broken", stopped: "no-room", unlisted: true });
  });

  it("Try again that fails at the page says no room again, not waiting", async () => {
    const downloads = tab();
    const put = store(PAGES).put;
    store(PAGES).put = async () => { throw new DOMException("full", "QuotaExceededError"); };
    await downloads.add("near-1");
    expect(entry(1)?.state).toBe("no-room");
    await downloads.add("near-1");
    expect(entry(1)?.state).toBe("no-room");
    expect((await row(1))?.stop).toBe("no-room");
    store(PAGES).put = put;
    before = noSignal; // nothing is left to fetch
    await downloads.add("near-1");
    expect(entry(1)?.state).toBe("ready");
    await expectWhole("near-1");
  });
});

describe("removing", () => {
  it("deleting one of two trails keeps the shared tiles", async () => {
    const downloads = tab();
    await downloads.add("near-1");
    await downloads.add("beside-2");
    const shared = keysOf("near-1", "v1").filter((key) => keysOf("beside-2", "v1").includes(key));
    expect(shared.length).toBeGreaterThan(0);
    await downloads.remove(1);
    expect(await storedTiles()).toEqual(keysOf("beside-2", "v1"));
    expect(held(PAGES)).toEqual(["/trails/beside-2"]);
    expect(held(MAP_ASSETS)).toEqual([...MAP_FILES].sort()); // the photo went
    await expectWhole("beside-2");
    expect(entries().map((e) => e.osmId)).toEqual([2]);
    await downloads.remove(2);
    await expectNothingKept();
  });

  it.each([
    ["the trail", (what: string) => what.startsWith("/v1/trails/")],
    ["the page", (what: string) => what.startsWith("/trails/")],
    ["a map file", (what: string) => what === MAP_FILES[8]],
    ["a tile", () => askedTiles().length === 30],
    ["a photo", (what: string) => what.endsWith(PHOTO)],
  ])("deleted while downloading: at %s", async (_name, now) => {
    const downloads = tab();
    let removed: Promise<void> | undefined;
    before = (what) => { if (!removed && now(what)) removed = downloads.remove(1); };
    await downloads.add("near-1");
    await removed;
    expect(await db.downloads.count()).toBe(0);
    await expectNothingKept();
    expect(entries()).toEqual([]);
  });

  it("deleting stops a request that isn't answering at once", async () => {
    const downloads = tab();
    before = (what) => (what.startsWith("/trails/") ? new Promise(() => {}) : undefined);
    const added = downloads.add("near-1");
    await idle();
    expect(asked.at(-1)).toBe("/trails/near-1");
    await downloads.remove(1); // the clock never moves, so nothing timed out
    await added;
    await expectNothingKept();
  });

  it("deleted in another tab while downloading", async () => {
    const [one, other] = [tab(), tab()];
    let removed: Promise<void> | undefined;
    before = (what) => { if (!removed && askedTiles().length === 30 && what.includes("|")) removed = other.remove(1); };
    await one.add("near-1");
    await removed;
    expect(askedTiles().length).toBeLessThan(50);
    expect(await db.downloads.count()).toBe(0);
    await expectNothingKept();
  });

  it("deleted and added again while downloading: the new one finishes", async () => {
    const downloads = tab();
    let again: Promise<unknown> | undefined;
    before = () => { if (!again && askedTiles().length === 30) again = Promise.all([downloads.remove(1), downloads.add("near-1")]); };
    await downloads.add("near-1");
    await again;
    expect(entry(1)?.state).toBe("ready");
    await expectWhole("near-1");
  });

  it("removeAll leaves nothing, a running download included", async () => {
    const downloads = tab();
    await downloads.add("beside-2");
    let removed: Promise<void> | undefined;
    before = () => { if (!removed && askedTiles().length > keysOf("beside-2", "v1").length + 5) removed = downloads.removeAll(); };
    await downloads.add("near-1");
    await removed;
    expect(await db.downloads.count()).toBe(0);
    await expectNothingKept();
    expect(entries()).toEqual([]);
  });
});

describe("clearing everything once the account is deleted", () => {
  const MARK = "ta-downloads-clear";
  /** One tab whose clock says `at`. */
  const tabAt = (at: number) => createDownloads({ db, map, locks, now: () => at, storage: { estimate: async () => ({ quota: 1000 * MB, usage: 0 }), persist: async () => true } });

  it("clears what was downloaded by then, and only then drops the mark", async () => {
    await tabAt(1000).add("near-1");
    localStorage.setItem(MARK, "2000");
    const marks: (string | null)[] = [];
    const drop = db.tiles.bulkDelete.bind(db.tiles);
    vi.spyOn(db.tiles, "bulkDelete").mockImplementation(((keys: string[]) => { marks.push(localStorage.getItem(MARK)); return drop(keys); }) as never);
    await tabAt(3000).clearMarked();
    expect(await db.downloads.count()).toBe(0);
    await expectNothingKept();
    expect(marks).toEqual(["2000"]);
    expect(localStorage.getItem(MARK)).toBeNull();
    expect(hasDownloads()).toBe(false);
  });

  it("keeps the mark when the phone can't be cleared, so the next look does it", async () => {
    await tabAt(1000).add("near-1");
    localStorage.setItem(MARK, "2000");
    const fault = vi.spyOn(db.downloads, "filter").mockImplementation(() => { throw new Error("storage failed"); });
    await expect(tabAt(3000).clearMarked()).rejects.toThrow("storage failed");
    expect(localStorage.getItem(MARK)).toBe("2000");
    fault.mockRestore();
    await tabAt(3000).clearMarked();
    await expectNothingKept();
    expect(localStorage.getItem(MARK)).toBeNull();
  });

  it("never clears a trail downloaded since", async () => {
    await tabAt(1000).add("near-1");
    localStorage.setItem(MARK, "2000");
    await tabAt(3000).add("far-3");
    await tabAt(4000).clearMarked();
    expect(entries().map((e) => e.slug)).toEqual(["far-3"]);
    await expectWhole("far-3");
    expect(await storedTiles()).toEqual(keysOf("far-3", "v1"));
  });

  it("nor the same trail asked for again before it was cleared, even by a phone whose clock went back", async () => {
    await tabAt(1000).add("near-1");
    localStorage.setItem(MARK, "2000");
    await tabAt(500).add("near-1");
    await tabAt(600).clearMarked();
    expect(entry(1)?.state).toBe("ready");
    await expectWhole("near-1");
  });

  it("clears a trail downloaded while the phone's clock was ahead, and keeps one downloaded since", async () => {
    await tabAt(9000).add("near-1");
    localStorage.setItem(MARK, "2000");
    await tabAt(3000).add("far-3");
    await tabAt(4000).clearMarked();
    expect(entries().map((e) => e.slug)).toEqual(["far-3"]);
    await expectWhole("far-3");
    expect(await storedTiles()).toEqual(keysOf("far-3", "v1"));
  });

  it("nor one from a clock that was ahead, asked for again before it was cleared", async () => {
    await tabAt(9000).add("near-1");
    localStorage.setItem(MARK, "2000");
    await tabAt(3000).add("near-1");
    await tabAt(4000).clearMarked();
    expect(entry(1)?.state).toBe("ready");
    await expectWhole("near-1");
  });

  it("clears what had no room to begin before the account was deleted, and keeps what's been asked for since", async () => {
    let at = 1000;
    const downloads = createDownloads({ db, map, locks, now: () => at, storage: { estimate: async () => ({ quota: 1000 * MB, usage: 0 }), persist: async () => true } });
    vi.spyOn(db.downloads, "put").mockImplementation((() => { throw new DOMException("full", "QuotaExceededError"); }) as never);
    await downloads.add("near-1");
    localStorage.setItem(MARK, "2000");
    at = 3000;
    await downloads.add("far-3");
    expect(entries().map((e) => e.state)).toEqual(["no-room", "no-room"]);
    await downloads.clearMarked();
    expect(entries()).toEqual([{ osmId: 3, slug: "far-3", state: "no-room" }]);
  });

  it("keeps a trail downloaded since, though the clock was put back afterwards", async () => {
    await tabAt(1000).add("near-1");
    localStorage.setItem(MARK, "2000");
    await tabAt(3000).add("far-3");
    await tabAt(2500).add("far-3"); // still the same download, not a fresh one
    expect((await row(3))?.addedAt).toBe(3000);
    await tabAt(2500).clearMarked();
    expect(entries().map((e) => e.slug)).toEqual(["far-3"]);
    await expectWhole("far-3");
  });

  it("keeps a note that a trail asked for since had no room, though the clock was put back afterwards", async () => {
    let at = 3000;
    const downloads = createDownloads({ db, map, locks, now: () => at, storage: { estimate: async () => ({ quota: 1000 * MB, usage: 0 }), persist: async () => true } });
    localStorage.setItem(MARK, "2000");
    vi.spyOn(db.downloads, "put").mockImplementation((() => { throw new DOMException("full", "QuotaExceededError"); }) as never);
    await downloads.add("far-3");
    at = 2500;
    await downloads.clearMarked();
    expect(entries()).toEqual([{ osmId: 3, slug: "far-3", state: "no-room" }]);
  });

  it.each([["later", 4000], ["earlier, by a clock put back", 1500]])("clears a trail downloaded between two deletions, the second dated %s, and keeps one from after both", async (_, second) => {
    localStorage.setItem(MARK, "2000"); // still waits when the second account is deleted
    await tabAt(3000).add("near-1");
    localStorage.setItem(MARK, String(second));
    await tabAt(second + 100).add("far-3");
    await tabAt(second + 200).clearMarked();
    expect(entries().map((e) => e.slug)).toEqual(["far-3"]);
    await expectWhole("far-3");
    expect(localStorage.getItem(MARK)).toBeNull();
  });

  it.each([["later", 4000], ["earlier, by a clock put back", 1500]])("a deletion after the first was dealt with, dated %s, clears what was kept then", async (_, second) => {
    localStorage.setItem(MARK, "2000");
    await tabAt(3000).add("near-1");
    await tabAt(3100).clearMarked();
    expect(entry(1)?.state).toBe("ready");
    localStorage.setItem(MARK, String(second));
    await tabAt(second + 100).clearMarked();
    expect(entries()).toEqual([]);
    await expectNothingKept();
  });

  // The second deletion's mark may be dated earlier than the first's 2000, by a clock put back.
  it.each([4000, 1500])("a tab that's late to clear for the first deletion keeps a trail downloaded since the second, at %s", async (second) => {
    localStorage.setItem(MARK, String(second));
    await tabAt(5000).add("far-3");
    await tabAt(5100).clearMarked(); // the second's own
    await expectWhole("far-3");
    expect(localStorage.getItem(MARK)).toBeNull();
    await tabAt(5200).clearMarked(); // the first's, late
    await expectWhole("far-3");
  });

  it("clears for a deletion whose mark couldn't be kept, once the one before was dealt with", async () => {
    localStorage.setItem(MARK, "2000");
    await tabAt(3000).add("near-1");
    await tabAt(3100).clearMarked();
    const full = vi.spyOn(localStorage, "setItem").mockImplementation(() => { throw new DOMException("full", "QuotaExceededError"); });
    setClearMark(4000);
    full.mockRestore();
    await tabAt(4100).clearMarked();
    expect(entries()).toEqual([]);
    await expectNothingKept();
  });

  describe("when the second deletion's mark can't be written while the first still waits", () => {
    /** The first deletion's mark waits, a trail is downloaded, and storage is full when the second deletion comes. */
    async function secondUnwritten(removeToo = false) {
      localStorage.setItem(MARK, "2000");
      await tabAt(3000).add("near-1");
      const set = localStorage.setItem.bind(localStorage);
      const full = vi.spyOn(localStorage, "setItem").mockImplementation((key: string, value: string) => {
        if (key === MARK && (removeToo || localStorage.getItem(MARK))) throw new DOMException("full", "QuotaExceededError");
        set(key, value);
      });
      setClearMark(4000);
      return full;
    }

    it("clears what was downloaded between them", async () => {
      await secondUnwritten(true);
      await tabAt(4100).clearMarked();
      await tabAt(4200).clearMarked(); // upkeep
      expect(entries()).toEqual([]);
      await expectNothingKept();
      expect(clearMark()).toBeUndefined();
    });

    it.each([["there's room once the first is gone", false], ["there's never room", true]])("upkeep clears it when the first try fails, if %s", async (_, never) => {
      await secondUnwritten(never);
      const fault = vi.spyOn(db.downloads, "filter").mockImplementation(() => { throw new Error("storage failed"); });
      await expect(tabAt(4100).clearMarked()).rejects.toThrow("storage failed");
      fault.mockRestore();
      await tabAt(4150).add("far-3"); // the next person's
      await tabAt(4200).clearMarked();
      expect(entries().map((e) => e.slug)).toEqual(["far-3"]);
      await expectWhole("far-3");
      expect(clearMark()).toBeUndefined();
    });

    /** What this tab hears when another writes its mark. */
    const otherTabMarks = (at: number) => {
      localStorage.setItem(MARK, String(at));
      window.dispatchEvent(Object.assign(new Event("storage"), { key: MARK, newValue: String(at) }));
    };

    // The later one may be dated earlier than this tab's 4000, by a clock put back.
    it.each([6000, 3000])("goes by another tab's later mark after that, and keeps what was downloaded since, at %s", async (later) => {
      (await secondUnwritten(true)).mockRestore();
      otherTabMarks(later);
      await tabAt(7000).add("far-3");
      localStorage.removeItem(MARK); // the other tab has cleared for it
      expect(clearMark()).toBeUndefined();
      await tabAt(7200).clearMarked(); // upkeep here
      await expectWhole("far-3");
    });

    it("isn't put off by word of an earlier mark that comes late", async () => {
      (await secondUnwritten(true)).mockRestore();
      window.dispatchEvent(Object.assign(new Event("storage"), { key: MARK, newValue: "2000" }));
      expect(clearMark()).toBe(4000);
      await tabAt(4200).clearMarked();
      expect(entries()).toEqual([]);
      await expectNothingKept();
    });
  });

  it("stops one that's downloading", async () => {
    const downloads = tabAt(1000);
    let cleared: Promise<void> | undefined;
    before = () => { if (cleared || askedTiles().length <= 5) return; localStorage.setItem(MARK, "2000"); cleared = downloads.clearMarked(); };
    await downloads.add("near-1");
    await cleared;
    expect(entries()).toEqual([]);
    await expectNothingKept();
  });

  it("without a mark it does nothing", async () => {
    await tabAt(1000).add("near-1");
    await tabAt(3000).clearMarked();
    await expectWhole("near-1");
  });
});

describe("two tabs at once", () => {
  it("a sweep that began before another tab's removal leaves that removal's mark", async () => {
    await tab().add("near-1");
    await tab().add("far-3");
    // The other tab deletes one while this one is sweeping, and is closed before its own turn to clear.
    const drop = db.headers.bulkDelete.bind(db.headers);
    vi.spyOn(db.headers, "bulkDelete").mockImplementationOnce((async (keys: string[]) => {
      await db.downloads.delete(1);
      localStorage.setItem("ta-downloads-left", "1");
      return drop(keys);
    }) as never);
    await tab().resume();
    expect(localStorage.getItem("ta-downloads-left")).toBe("1");
    // The next sweep clears its pieces, and the mark goes with the last download.
    await tab().resume();
    expect(await storedTiles()).toEqual(keysOf("far-3", "v1"));
    await tab().remove(3);
    expect(localStorage.getItem("ta-downloads-left")).toBeNull();
    expect(hasDownloads()).toBe(false);
  });

  it("download one after the other, and both finish", async () => {
    let most = 0;
    before = () => { most = Math.max(most, entries().filter((e) => e.state === "downloading").length); };
    const whose: string[] = [];
    const [one, other] = [tab(), tab()];
    subscribe(() => {
      const running = entries().find((e) => e.state === "downloading")?.slug;
      if (running && running !== whose.at(-1)) whose.push(running);
    });
    await Promise.all([one.add("near-1"), other.add("far-3")]);
    expect(most).toBe(1);
    expect(whose).toEqual(["near-1", "far-3"]);
    expect(entries().map((e) => e.state)).toEqual(["ready", "ready"]);
    await expectWhole("near-1");
    await expectWhole("far-3");
  });

  it("adding the same trail in both downloads it once", async () => {
    await Promise.all([tab().add("near-1"), tab().add("near-1")]);
    expect(askedTiles()).toHaveLength(keysOf("near-1", "v1").length);
    expect(entry(1)?.state).toBe("ready");
  });
});

describe("updating", () => {
  async function ready() {
    const downloads = tab();
    await downloads.add("near-1");
    const d = await row(1);
    if (!d) throw new Error("not stored");
    asked = [];
    states = [];
    return { downloads, d };
  }

  it("a failed update keeps the old copy", async () => {
    const { downloads, d } = await ready();
    version = "v2";
    let count = 0;
    before = (what) => { if (what.includes("v2") && ++count > 20) noSignal(); };
    await downloads.run(d, { map: true });
    expect((await row(1))?.active).toEqual(d.active);
    await expectWhole("near-1", "v1");
    expect(states).toEqual(["updating", "ready"]);
    expect(entry(1)).toMatchObject({ state: "ready", stopped: "paused" });
    before = () => {};
    nav.onLine = true;
    asked = [];
    await downloads.resume();
    await expectWhole("near-1", "v2");
    expect(askedTiles()).toHaveLength(keysOf("near-1", "v1").length - 20);
    expect(await storedTiles()).toEqual(keysOf("near-1", "v2"));
    expect(entry(1)?.stopped).toBeUndefined();
  });

  it("an update asked for with no signal carries on later", async () => {
    const { downloads, d } = await ready();
    version = "v2";
    before = noSignal;
    await downloads.run(d, { map: true });
    expect(entry(1)).toMatchObject({ state: "ready", stopped: "paused" });
    before = () => {};
    nav.onLine = true;
    await downloads.resume();
    await expectWhole("near-1", "v2");
  });

  it("without room for both, says so and changes nothing", async () => {
    const { downloads, d } = await ready();
    version = "v2";
    free = 49 * MB;
    await downloads.run(d, { map: true });
    expect(await row(1)).toEqual({ ...d, stop: "no-room" });
    expect(entry(1)).toMatchObject({ state: "ready", stopped: "no-room" });
    expect(asked).toEqual([]);
    await expectWhole("near-1", "v1");
  });

  it("a refresh keeps the map's version and tiles, and replaces the page with its app files", async () => {
    const { downloads, d } = await ready();
    version = "v2";
    build = "release-two";
    install(build);
    await db.downloads.update(1, { newerMap: true });
    await downloads.run(d, { map: false });
    expect(asked.filter((a) => a.includes("|") || a.startsWith("version"))).toEqual([]);
    await expectWhole("near-1", "v1", "release-two");
    expect(held(APP_FILES)).toEqual([chunk("release-two"), manifest("release-two")].sort());
    expect(entry(1)?.state).toBe("newer-map");
  });

  it("a refresh that fails changes nothing and says nothing", async () => {
    const { downloads, d } = await ready();
    before = noSignal;
    await downloads.run(d, { map: false });
    expect(await row(1)).toEqual(d);
    expect(entry(1)).toEqual({ osmId: 1, slug: "near-1", state: "ready", bytes: d.active?.bytes });
  });

  it("a map update that finds nothing newer is over: no newer map is offered", async () => {
    const { downloads, d } = await ready();
    await db.downloads.update(1, { newerMap: true });
    await downloads.run(d, { map: true });
    expect((await row(1))?.newerMap).toBeUndefined();
    expect(entry(1)?.state).toBe("ready");
  });

  it("an update asked for after a refresh was cut off isn't forgotten", async () => {
    const { downloads, d } = await ready();
    if (!d.active) throw new Error("not stored");
    await db.downloads.update(1, { pending: { ...d.active, bytes: 0, at: 1 } }); // the refresh
    version = "v2";
    before = noSignal;
    await downloads.run(d, { map: true });
    expect(entry(1)).toMatchObject({ state: "ready", stopped: "paused" });
    before = () => {};
    nav.onLine = true;
    await downloads.resume();
    await expectWhole("near-1", "v2");
  });

  it("a refresh that fails partway leaves what an earlier update said", async () => {
    const { downloads, d } = await ready();
    await db.downloads.update(1, { stop: "no-room" });
    before = (what) => { if (what.startsWith("/trails/")) noSignal(); };
    await downloads.run(d, { map: false });
    expect(await row(1)).toEqual({ ...d, stop: "no-room" });
    expect(entry(1)).toMatchObject({ state: "ready", stopped: "no-room" });
  });

  it("a quiet refresh keeps the copy's own state, and shows no percentage", async () => {
    const { downloads, d } = await ready();
    await db.downloads.update(1, { newerMap: true, stop: "failed" }); // an update that failed earlier
    const seen = new Set<string>();
    const heard: string[] = [];
    subscribe(() => { heard.push(localStorage.getItem("ta-downloads") ?? ""); });
    before = async (what) => {
      seen.add(localStorage.getItem("ta-downloads") ?? "");
      if (what !== "/conditions/alerts.json") return;
      void downloads.remove(9); // the list is rewritten partway through the refresh
      await idle();
    };
    await downloads.run(d, { map: false });
    const shown = heard.map((text) => JSON.parse(text).all[0]);
    expect(new Set(shown.map((e) => e.state))).toEqual(new Set(["newer-map"]));
    expect(shown.slice(0, -1).every((e) => e.stopped === "failed")).toBe(true);
    expect([...heard, ...seen].filter((text) => text.includes("percent"))).toEqual([]);
  });

  it("a refresh doesn't undo a map update that stopped partway: it carries on with it", async () => {
    const { downloads, d } = await ready();
    version = "v2";
    before = (what) => { if (what.includes("v2-terrain")) noSignal(); };
    await downloads.run(d, { map: true });
    before = () => {};
    nav.onLine = true;
    await downloads.run(d, { map: false });
    await expectWhole("near-1", "v2");
  });

  it("a repair fetches only the missing tile, and doesn't say it works until it's back", async () => {
    const { downloads, d } = await ready();
    const lost = d.active?.tiles[5] ?? "";
    await db.tiles.delete(lost);
    await db.downloads.update(1, { broken: true });
    await downloads.run(d, { map: false });
    expect(askedTiles()).toEqual([lost]);
    expect(states).toEqual(["downloading", "ready"]);
    expect((await row(1))?.broken).toBeUndefined();
    await expectWhole("near-1");
  });

  it("a repair whose map version is gone from the server moves to the new one, never mixing them", async () => {
    const { downloads, d } = await ready();
    await db.tiles.delete(tileKey("v1-basemap", "basemap", [0, 0, 0]));
    await db.downloads.update(1, { broken: true });
    version = "v2";
    await downloads.run(d, { map: false });
    const active = (await row(1))?.active;
    expect(active).toMatchObject({ basemap: "v2-basemap", terrain: "v1-terrain" });
    expect(active?.tiles.filter((key) => key.includes("|basemap|")).every((key) => key.startsWith("v2-"))).toBe(true);
    expect(await storedTiles()).toEqual(active?.tiles.toSorted());
  });

  it("a renamed trail moves to its new address", async () => {
    const { downloads, d } = await ready();
    const { osmId, line, photos } = TRAILS["near-1"] ?? { osmId: 1, line: [], photos: [] };
    TRAILS["renamed-1"] = { osmId, line, photos };
    try {
      await downloads.run({ ...d, slug: "renamed-1" }, { map: false });
      await expectWhole("renamed-1");
      expect(await row(1)).toMatchObject({ slug: "renamed-1" });
      expect(held(PAGES)).toEqual(["/trails/renamed-1"]);
    } finally {
      delete TRAILS["renamed-1"];
    }
  });
});

describe("the app's release", () => {
  it("keeps nothing until the app has installed, and carries on once it has", async () => {
    let installed = (_registration: object) => {};
    nav.serviceWorker.ready = new Promise((done) => { installed = done; });
    const added = tab().add("near-1");
    await idle();
    expect(asked).toEqual([]);
    installed({});
    await added;
    expect(entry(1)?.state).toBe("ready");
  });

  it("doesn't wait for ever for the install: it pauses, then carries on when the app takes over", async () => {
    nav.serviceWorker.ready = new Promise(() => {});
    await through(tab().add("near-1"));
    expect(entry(1)?.state).toBe("paused");
    expect(asked).toEqual([]);
    nav.serviceWorker.ready = Promise.resolve({});
    nav.serviceWorker.dispatchEvent(new Event("controllerchange"));
    await vi.waitFor(() => expect(entry(1)?.state).toBe("ready"));
  });

  it("a page from a newer release looks for that release, pauses, and carries on when it's installed", async () => {
    build = "release-two";
    await tab().add("near-1");
    expect(updated).toHaveBeenCalledTimes(1);
    expect(entry(1)?.state).toBe("paused");
    expect(held(PAGES)).toEqual([]);
    install(build);
    nav.serviceWorker.dispatchEvent(new Event("controllerchange"));
    await vi.waitFor(() => expect(entry(1)?.state).toBe("ready"));
    await expectWhole("near-1");
  });
});

describe("a release that takes over during a run", () => {
  /** A service worker as the page sees it. `finish`: it has cleared the old release's files. */
  function takeOver() {
    const worker = Object.assign(new EventTarget(), { state: "activating" });
    const old = [...store(PRECACHE).files];
    build = "release-two";
    install(build);
    for (const [url, body] of old) store(PRECACHE).files.set(url, body);
    nav.serviceWorker.controller = worker;
    nav.serviceWorker.dispatchEvent(new Event("controllerchange"));
    return () => {
      install(build);
      worker.state = "activated";
      worker.dispatchEvent(new Event("statechange"));
    };
  }

  it("and has yet to clear the old one's files: a download that waits for it, and one asked for then, carry on once it has", async () => {
    build = "release-two";
    await tab().add("near-1");
    expect(entry(1)?.state).toBe("paused");
    const finish = takeOver();
    const added = tab().add("far-3");
    await idle();
    finish();
    await added;
    await vi.waitFor(() => expect(entry(1)?.state).toBe("ready"));
    await expectWhole("near-1");
    await expectWhole("far-3");
  });

  it("while a page is fetched, with the old one's files still there: it carries on once they've gone", async () => {
    let finish = () => {};
    before = (what) => {
      if (what === "/trails/near-1" && build !== "release-two") finish = takeOver();
    };
    const added = tab().add("near-1");
    await idle();
    finish();
    await added;
    expect(entry(1)?.state).toBe("ready");
    await expectWhole("near-1");
  });

  it("between fetching the page and finding the mismatch: it tries again at once", async () => {
    const read = store(PRECACHE).keys;
    before = (what) => {
      if (what !== "/trails/near-1" || build === "release-two") return;
      build = "release-two"; // the page is the new release's
      store(PRECACHE).keys = async () => {
        const old = await read();
        store(PRECACHE).keys = read;
        install(build);
        nav.serviceWorker.dispatchEvent(new Event("controllerchange"));
        return old;
      };
    };
    await tab().add("near-1");
    expect(entry(1)?.state).toBe("ready");
    await expectWhole("near-1");
  });

  it("stops listening when the run ends, unless it's waiting for a release", async () => {
    const add = vi.spyOn(nav.serviceWorker, "addEventListener");
    const remove = vi.spyOn(nav.serviceWorker, "removeEventListener");
    await tab().add("near-1");
    expect(add).toHaveBeenCalled();
    expect(remove.mock.calls.map(([, listener]) => listener)).toEqual(add.mock.calls.map(([, listener]) => listener));
    asked = [];
    nav.serviceWorker.dispatchEvent(new Event("controllerchange"));
    await idle();
    expect(asked).toEqual([]);
  });
});

describe("cut off by the phone closing the app", () => {
  /** What was on the phone when the app closed: nothing after `at` happens, and the lock is let go. */
  async function cutOff(at: (cut: () => Promise<never>) => void, work: () => Promise<unknown>) {
    let closed = () => {};
    const cut = new Promise<void>((done) => { closed = done; });
    at(() => {
      closed();
      return new Promise<never>(() => {});
    });
    void work();
    await cut;
    await idle();
    vi.restoreAllMocks();
    before = () => {};
    locks = lockManager();
  }
  const page = async () => (await store(PAGES).match("/trails/near-1"))?.text();

  it("while fetching: it isn't ready, and resuming finishes it", async () => {
    await cutOff((cut) => { before = afterTiles(20, cut); }, () => tab().add("near-1"));
    expect((await row(1))?.active).toBeUndefined();
    const kept = await storedTiles();
    asked = [];
    await tab().resume();
    await expectWhole("near-1");
    expect(askedTiles().filter((key) => kept.includes(key))).toEqual([]);
  });

  it("before anything was planned: resuming finishes it", async () => {
    await cutOff((cut) => { before = cut; }, () => tab().add("near-1"));
    await tab().resume();
    await expectWhole("near-1");
  });

  /** The last step of an update, stopped before or after each of its parts. */
  const parts: [string, (cut: () => Promise<never>) => void][] = [
    ["before the new page is put in place", (cut) => { store(PAGES).put = cut; }],
    ["after the new page is put in place", (cut) => {
      const pages = store(PAGES);
      const put = pages.put;
      pages.put = async (key, response) => {
        await put(key, response);
        pages.put = put;
        return cut();
      };
    }],
    ["before unused tiles are dropped", (cut) => { vi.spyOn(db.tiles, "bulkDelete").mockImplementation(cut as never); }],
    ["before unused files are dropped", (cut) => { store(APP_FILES).delete = cut; }],
  ];
  it.each(parts)("%s: with no signal the next resume leaves one whole copy and nothing else", async (_name, at) => {
    await tab().add("near-1");
    const d = await row(1);
    if (!d) throw new Error("not stored");
    version = "v2";
    build = "release-two";
    install(build);
    await cutOff(at, () => tab().run(d, { map: true }));
    for (const name of [PAGES, APP_FILES]) {
      const { files, saved } = store(name);
      stores.set(name, Object.assign(new Store(), { files, saved }));
    }
    // Whichever page is there, its app files are too, even before resuming.
    const release = (await page())?.includes("release-two") ? "release-two" : "release-one";
    expect(held(APP_FILES)).toEqual(expect.arrayContaining([chunk(release), manifest(release)]));

    before = noSignal;
    await tab().resume();
    await expectWhole("near-1", "v2", "release-two");
    expect((await row(1))?.pending).toBeUndefined();
    expect(entry(1)?.state).toBe("ready");
    expect(await storedTiles()).toEqual(keysOf("near-1", "v2"));
    expect(await db.headers.count()).toBe(2);
    expect(held(APP_FILES)).toEqual([chunk("release-two"), manifest("release-two")].sort());
  });

  /** An update stopped just after its page was put in place, then one of its own tiles lost. */
  async function swapCutOffThenTileLost() {
    await tab().add("near-1");
    const d = await row(1);
    if (!d) throw new Error("not stored");
    version = "v2";
    build = "release-two";
    install(build);
    const at = parts[1]?.[1];
    if (at) await cutOff(at, () => tab().run(d, { map: true }));
    expect(await page()).toContain("release-two");
    await db.tiles.delete(keysOf("near-1", "v2")[0] ?? "");
    asked = [];
    return d;
  }

  it("a tile of the new copy lost after its page went in: it isn't put in use, and fetches only that tile", async () => {
    await swapCutOffThenTileLost();
    before = noSignal;
    await tab().resume();
    expect((await row(1))?.active?.basemap).toBe("v1-basemap");
    expect(entry(1)?.state).toBe("broken"); // the page in place isn't the old copy's any more
    before = () => {};
    nav.onLine = true;
    asked = [];
    await tab().resume();
    expect(askedTiles()).toEqual([keysOf("near-1", "v2")[0]]);
    expect(entry(1)?.state).toBe("ready");
    await expectWhole("near-1", "v2", "release-two");
  });

  it("the same with no room to fetch it: the old copy has lost its page, and says so", async () => {
    await swapCutOffThenTileLost();
    free = 49 * MB;
    await tab().resume();
    expect(entry(1)).toMatchObject({ state: "broken", stopped: "no-room" });
    expect(asked).toEqual([]);
  });

  it("a storage error just after the new page is in place: the next try only finishes that, so the page never loses its app files", async () => {
    await tab().add("near-1");
    const d = await row(1);
    if (!d) throw new Error("not stored");
    build = "release-two";
    install(build);
    const pages = store(PAGES);
    const put = pages.put;
    pages.put = async (key, response) => {
      pages.put = put;
      await put(key, response);
      before = (what) => { if (what.startsWith("/trails/")) noSignal(); }; // a try from the start would get only this far
      throw new DOMException("x", "UnknownError");
    };
    await through(tab().run(d, { map: false }));
    before = () => {};
    await expectWhole("near-1", "v1", "release-two");
  });

  it("while deleting: resuming clears the rest, even with nothing left to download", async () => {
    await tab().add("near-1");
    await cutOff((cut) => { vi.spyOn(db.tiles, "bulkDelete").mockImplementation(cut as never); }, () => tab().remove(1));
    expect((await storedTiles()).length).toBeGreaterThan(0);
    await tab().resume();
    await expectNothingKept();
  });

  it.each([["finished", "ready"], ["lost signal", "paused"], ["was updated", "ready"]])("one that %s while the phone's database couldn't be read for a moment says how it ended", async (how, state) => {
    const downloads = tab();
    if (how === "was updated") {
      await downloads.add("near-1");
      version = "v2";
    }
    if (how === "lost signal") before = afterTiles(20, noSignal);
    const read = db.downloads.toCollection.bind(db.downloads);
    let failing = false;
    vi.spyOn(db.downloads, "toCollection").mockImplementation((() => {
      if (failing) throw new Error("storage failed");
      return read();
    }) as never);
    // The last read of a run is the one just before the lock is given up.
    const real = locks.request;
    locks.request = (name, fn) => real(name, () => {
      const drop = db.tiles.bulkDelete.bind(db.tiles);
      vi.spyOn(db.tiles, "bulkDelete").mockImplementationOnce(((keys: string[]) => {
        failing = true;
        setTimeout(() => { failing = false; }, 1500);
        return drop(keys);
      }) as never);
      return fn();
    });
    const d = await row(1);
    await through<unknown>(d ? downloads.run(d, { map: true }) : downloads.add("near-1"));
    expect(entry(1)?.state).toBe(state);
  });

  it("the list no longer says downloading once the app has looked", async () => {
    await cutOff((cut) => { before = afterTiles(20, cut); }, () => tab().add("near-1"));
    expect(entry(1)?.state).toBe("downloading");
    before = noSignal;
    await tab().resume();
    expect(entry(1)?.state).toBe("paused");
  });
});

it("never clears pieces while a download can't be read: it may be using them", async () => {
  const downloads = tab();
  await downloads.add("near-1");
  await db.downloads.update(1, { active: { odd: true } as never });
  await downloads.add("far-3");
  await expectWhole("far-3");
  expect(await storedTiles()).toEqual(expect.arrayContaining(keysOf("near-1", "v1")));
});

describe("a kept page's code, after a later release has changed the phone's database", () => {
  const AREA_FILE = "/_next/static/chunks/areas.js";
  /** Opens the phone's database as that release would, and stores a map area that no download names. */
  async function laterRelease() {
    vi.spyOn(console, "warn").mockImplementation(() => {}); // Dexie says it's making way for the upgrade
    const later = new Dexie(db.name);
    later.version(2).stores({ downloads: "osmId, slug", tiles: "key", headers: "key", areas: "id" });
    await later.table("areas").put({ id: 1, tiles: ["area-tile"] });
    await later.table("tiles").put({ key: "area-tile", data: new ArrayBuffer(1) });
    await later.table("headers").put({ key: "area-header" });
    later.close();
    for (const [name, url] of [[APP_FILES, AREA_FILE], [MAP_ASSETS, "/map/area.json"], [PAGES, "/trails/area"]] as const) await store(name).put(url, new Response("area"));
  }
  async function expectAreaWhole() {
    expect(await db.tiles.get("area-tile")).toBeDefined();
    expect(await db.headers.get("area-header")).toBeDefined();
    expect([held(APP_FILES), held(MAP_ASSETS), held(PAGES)]).toEqual([expect.arrayContaining([AREA_FILE]), expect.arrayContaining(["/map/area.json"]), expect.arrayContaining(["/trails/area"])]);
  }

  it.each([["one", () => tab().remove(1)], ["all", () => tab().removeAll()]])("removing %s takes it off the list, and leaves the pieces for the newer code to clear", async (_name, remove) => {
    await tab().add("near-1");
    await laterRelease();
    const had = await storedTiles();
    await remove();
    expect(await db.downloads.count()).toBe(0);
    expect(entries()).toEqual([]);
    expect(await storedTiles()).toEqual(had);
    await expectAreaWhole();
    expect(hasDownloads()).toBe(true); // so the newer code looks, though the list is empty
  });

  it("a database upgraded while this page is open counts too", async () => {
    const downloads = tab();
    await downloads.add("near-1");
    await laterRelease();
    await downloads.resume();
    await downloads.remove(1);
    await expectAreaWhole();
  });

  it("a download that loses signal pauses, and finishes later", async () => {
    await laterRelease();
    before = afterTiles(20, noSignal);
    await tab().add("near-1");
    expect(entry(1)?.state).toBe("paused");
    await expectAreaWhole();
    before = () => {};
    nav.onLine = true;
    await tab().resume();
    expect(entry(1)?.state).toBe("ready");
    await expectWhole("near-1");
    await expectAreaWhole();
  });

  it("a full phone says so, and marks what it couldn't clear", async () => {
    await laterRelease();
    vi.spyOn(db.tiles, "put").mockImplementation(() => { throw new DOMException("full", "QuotaExceededError"); });
    await tab().add("near-1");
    expect(entry(1)?.state).toBe("no-room");
    expect(await row(1)).toMatchObject({ stop: "no-room" });
    await expectAreaWhole();
    expect(localStorage.getItem("ta-downloads-left")).toBe("1");
  });
});
