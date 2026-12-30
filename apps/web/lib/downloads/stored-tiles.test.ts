import "fake-indexeddb/auto"; // before Dexie, which looks for IndexedDB as it loads
import type { Position } from "@trailaroo/core/client";
import { tilesAround } from "@trailaroo/core/tile-cover";
import type { AddProtocolAction } from "maplibre-gl";
import { Protocol } from "pmtiles";
import { describe, expect, it, vi } from "vitest";
import { type DownloadsDb, headerKey, type MapFile, openDownloads, type Pack, tileKey } from "./db";
import { coversPoint, renewedOnFailure, withStored } from "./stored-tiles";

const HERE: Position = [149.13, -35.28];
const TILE = [14, 14_981, 9_904] as const;
const bounds: [number, number, number, number] = [148, -36, 151, -34];
const url = (file: MapFile) => `pmtiles://https://tiles.example/act/${file}.pmtiles`;
const tileUrl = (file: MapFile) => `${url(file)}/${TILE.join("/")}`;
const bytes = (...b: number[]) => new Uint8Array(b).buffer;

let n = 0;
const open = () => openDownloads(`t${n++}`);
const pack = (version: string, at: number): Pack => ({ basemap: `${version}-map`, terrain: `${version}-terrain`, at, tiles: [], files: [], bytes: 0, trail: { slug: "a", name: "A", lines: [[HERE]], lengthM: 1, start: HERE } });
const download = (db: DownloadsDb, osmId: number, packs: { active?: Pack; pending?: Pack }) => db.downloads.put({ osmId, slug: `t${osmId}`, name: "T", addedAt: 0, ...packs });
const store = (db: DownloadsDb, version: string, data: ArrayBuffer, file: MapFile = "basemap", at: readonly [number, number, number] = TILE) =>
  db.tiles.put({ key: tileKey(version, file, [...at]), data });

/** A network that answers "net", and records what it was asked. */
const fakeNetwork = () => vi.fn<AddProtocolAction>(async () => ({ data: "net" }));
/** A network that never replies: weak signal. */
const silent: AddProtocolAction = () => new Promise(() => {});
const ask = (action: AddProtocolAction, u: string) => action({ url: u, type: u.endsWith(".pmtiles") ? "json" : "arrayBuffer" }, new AbortController());

describe("withStored", () => {
  it("a stored tile is returned without calling the network", async () => {
    const db = open();
    await download(db, 1, { active: pack("v1", 1) });
    await store(db, "v1-map", bytes(1, 2, 3));
    const network = fakeNetwork();
    expect((await ask(withStored(db, network), tileUrl("basemap"))).data).toEqual(new Uint8Array([1, 2, 3]));
    expect(network).not.toHaveBeenCalled();
  });

  it("answers from the phone while the network never replies", async () => {
    const db = open();
    await download(db, 1, { active: pack("v1", 1) });
    await store(db, "v1-map", bytes(1));
    await db.headers.put({ key: headerKey("v1-map", "basemap"), minzoom: 0, maxzoom: 14, bounds });
    const tiles = withStored(db, silent);
    expect((await ask(tiles, tileUrl("basemap"))).data).toEqual(new Uint8Array([1]));
    expect((await ask(tiles, url("basemap"))).data).toMatchObject({ maxzoom: 14 });
  });

  it("TileJSON comes from the stored header", async () => {
    const db = open();
    await download(db, 1, { active: pack("v1", 1) });
    await db.headers.put({ key: headerKey("v1-map", "basemap"), minzoom: 0, maxzoom: 14, bounds });
    expect((await ask(withStored(db, silent), url("basemap"))).data).toEqual({ tiles: [`${url("basemap")}/{z}/{x}/{y}`], minzoom: 0, maxzoom: 14, bounds });
  });

  it("a stored empty tile is empty, not an error", async () => {
    const db = open();
    await download(db, 1, { active: pack("v1", 1) });
    await store(db, "v1-map", bytes());
    await store(db, "v1-terrain", bytes(), "terrain");
    const tiles = withStored(db, silent);
    expect((await ask(tiles, tileUrl("basemap"))).data).toEqual(new Uint8Array());
    expect((await ask(tiles, tileUrl("terrain"))).data).toBeNull();
  });

  it("prefers the newest map version when two hold the tile", async () => {
    const db = open();
    // The older one is first by osmId, so table order can't pick the newest by luck; the newest is still pending.
    await download(db, 1, { active: pack("old", 1) });
    await download(db, 2, { pending: pack("new", 2) });
    await store(db, "old-map", bytes(1));
    await store(db, "new-map", bytes(2));
    expect((await ask(withStored(db, silent), tileUrl("basemap"))).data).toEqual(new Uint8Array([2]));
  });

  it("finds a download stored after the map started", async () => {
    const db = open();
    const tiles = withStored(db, fakeNetwork());
    expect((await ask(tiles, tileUrl("basemap"))).data).toBe("net");
    await store(db, "v1-map", bytes(7));
    await download(db, 1, { active: pack("v1", 1) });
    await vi.waitFor(async () => expect((await ask(tiles, tileUrl("basemap"))).data).toEqual(new Uint8Array([7])));
  });

  it("a tile not stored goes to the network", async () => {
    const db = open();
    await download(db, 1, { active: pack("v1", 1) });
    const network = fakeNetwork();
    expect((await ask(withStored(db, network), tileUrl("basemap"))).data).toBe("net");
    expect((await ask(withStored(db, network), url("basemap"))).data).toBe("net");
    expect(network).toHaveBeenCalledTimes(2);
  });

  it("a storage error goes to the network", async () => {
    const db = open();
    db.close(); // as in a private window or with storage blocked: every read fails
    expect((await ask(withStored(db, fakeNetwork()), tileUrl("basemap"))).data).toBe("net");
    await expect(coversPoint(db, HERE)).resolves.toBe(false);
  });
});

describe("a database that is slow to open", () => {
  /** Every read waits until `answer` is called, as when the browser never finishes opening the database. */
  async function held() {
    const db = open();
    await download(db, 1, { active: pack("v1", 1) });
    await store(db, "v1-map", bytes(5));
    const zoom8 = tilesAround([[HERE]], 0, 8).at(-1);
    if (!zoom8) throw new Error("no tile");
    await store(db, "v1-map", bytes(1), "basemap", zoom8);
    db.close({ disableAutoOpen: false });
    let answer = () => {};
    const opened = new Promise<void>((done) => { answer = done; });
    db.on("ready", () => opened);
    void db.open();
    return { db, answer };
  }

  /** A network that fails at once: no signal. */
  const noSignal: AddProtocolAction = async () => { throw new TypeError("Failed to fetch"); };
  /** The request's answer, when the database answers only once the network has been asked. */
  async function slowly(db: DownloadsDb, network: AddProtocolAction, u: string, answer: () => void) {
    const asked = vi.fn(network);
    const got = ask(withStored(db, asked, 20), u);
    got.catch(() => {}); // the test looks at it below
    await vi.waitFor(() => expect(asked).toHaveBeenCalledOnce());
    answer();
    return got;
  }

  it("with no signal, still gives the stored tile when the database answers late", async () => {
    const { db, answer } = await held();
    expect((await slowly(db, noSignal, tileUrl("basemap"), answer)).data).toEqual(new Uint8Array([5]));
  });

  it("gives the stored tile when the database is slow and the network never answers", async () => {
    const { db, answer } = await held();
    expect((await slowly(db, silent, tileUrl("basemap"), answer)).data).toEqual(new Uint8Array([5]));
  });

  it("fails as the network did when the late answer is that nothing is stored", async () => {
    const { db, answer } = await held();
    await expect(slowly(db, noSignal, `${url("basemap")}/14/0/0`, answer)).rejects.toThrow("Failed to fetch");
  });

  it("goes to the network after a short wait when the database never answers", async () => {
    const { db } = await held();
    expect((await ask(withStored(db, fakeNetwork(), 20), tileUrl("basemap"))).data).toBe("net");
  });

  it("uses the phone first again once the database has answered", async () => {
    const { db, answer } = await held();
    const network = fakeNetwork();
    const tiles = withStored(db, network, 20);
    await ask(tiles, tileUrl("basemap"));
    answer();
    await vi.waitFor(async () => expect((await ask(tiles, tileUrl("basemap"))).data).toEqual(new Uint8Array([5])));
    network.mockClear();
    await ask(tiles, tileUrl("basemap"));
    expect(network).not.toHaveBeenCalled();
  });

  it("a cancelled request stops waiting for the database: MapLibre has few slots and frees one only when it settles", async () => {
    const { db } = await held(); // never answers
    const cancel = async (network: AddProtocolAction, afterMs: number) => {
      const abort = new AbortController();
      const got = withStored(db, network, 20)({ url: tileUrl("terrain"), type: "arrayBuffer" }, abort);
      setTimeout(() => abort.abort(), afterMs);
      return got;
    };
    await expect(cancel(noSignal, 60)).rejects.toMatchObject({ name: "AbortError" });
    await expect(cancel(silent, 60)).rejects.toMatchObject({ name: "AbortError" });
    // Cancelled before the network was even asked.
    const network = fakeNetwork();
    await expect(cancel(network, 0)).rejects.toMatchObject({ name: "AbortError" });
    expect(network).not.toHaveBeenCalled();
  });

  it("says a point is covered however late the answer comes", async () => {
    const { db, answer } = await held();
    let covered: boolean | undefined;
    const asked = coversPoint(db, HERE).then((yes) => { covered = yes; });
    await new Promise((done) => setTimeout(done, 2100));
    expect(covered).toBeUndefined();
    answer();
    await asked;
    expect(covered).toBe(true);
  });
});

describe("a tile that is slow to read once the downloads are known", () => {
  /** The downloads have been read; the tile's own read waits until `answer` is called. */
  async function slowTile(network: AddProtocolAction, what: "tile" | "header" = "tile") {
    const db = open();
    await download(db, 1, { active: pack("v1", 1) });
    await store(db, "v1-map", bytes(5));
    await db.headers.put({ key: headerKey("v1-map", "basemap"), minzoom: 0, maxzoom: 14, bounds });
    const tiles = withStored(db, network, 20);
    await ask(tiles, tileUrl("basemap")); // the downloads are known from here on
    let answer = () => {};
    const answered = new Promise<void>((done) => { answer = done; });
    const table = what === "tile" ? db.tiles : db.headers;
    const get = table.get.bind(table) as (key: string) => Promise<unknown>;
    const reads = vi.spyOn(table, "get").mockImplementation(((key: string) => answered.then(() => get(key))) as never);
    return { tiles, answer, reads };
  }

  it.each([["tile", tileUrl("basemap")], ["header", url("basemap")]] as const)("the network is asked too after a short wait for a %s", async (what, u) => {
    const { tiles } = await slowTile(fakeNetwork(), what);
    expect((await ask(tiles, u)).data).toBe("net");
  });

  it("a stored tile that comes late still counts when the network fails, or never answers", async () => {
    for (const network of [async () => { throw new TypeError("Failed to fetch"); }, silent]) {
      const asked = vi.fn<AddProtocolAction>(network);
      const { tiles, answer } = await slowTile(asked);
      const got = ask(tiles, tileUrl("basemap"));
      await vi.waitFor(() => expect(asked).toHaveBeenCalledOnce());
      answer();
      expect((await got).data).toEqual(new Uint8Array([5]));
    }
  });

  it("one that comes within the wait makes no request", async () => {
    const network = fakeNetwork();
    const db = open();
    await download(db, 1, { active: pack("v1", 1) });
    await store(db, "v1-map", bytes(5));
    const tiles = withStored(db, network, 10_000);
    await ask(tiles, tileUrl("basemap"));
    const get = db.tiles.get.bind(db.tiles) as (key: string) => Promise<unknown>;
    vi.spyOn(db.tiles, "get").mockImplementation(((key: string) => new Promise((done) => setTimeout(done, 50)).then(() => get(key))) as never);
    expect((await ask(tiles, tileUrl("basemap"))).data).toEqual(new Uint8Array([5]));
    expect(network).not.toHaveBeenCalled();
  });

  it("a cancelled request stops waiting for it, before the network is asked and after", async () => {
    const network = vi.fn(silent);
    const { tiles, reads } = await slowTile(network);
    for (const until of [() => expect(reads).toHaveBeenCalled(), () => expect(network).toHaveBeenCalled()]) {
      const abort = new AbortController();
      const got = tiles({ url: tileUrl("basemap"), type: "arrayBuffer" }, abort);
      got.catch(() => {});
      await vi.waitFor(until, { interval: 1 });
      abort.abort();
      await expect(got).rejects.toMatchObject({ name: "AbortError" });
    }
  });
});

describe("renewedOnFailure", () => {
  it("asks again after a failed request: pmtiles keeps a failed header for good", async () => {
    const fetch = vi.fn(async () => { throw new TypeError("Failed to fetch"); });
    vi.stubGlobal("fetch", fetch);
    const network = renewedOnFailure(() => new Protocol().tile);
    await expect(ask(network, tileUrl("basemap"))).rejects.toThrow("Failed to fetch");
    await expect(ask(network, tileUrl("basemap"))).rejects.toThrow("Failed to fetch");
    expect(fetch).toHaveBeenCalledTimes(2);
    vi.unstubAllGlobals();
  });
});

describe("coversPoint", () => {
  it("is true inside a download's area and false elsewhere", async () => {
    const db = open();
    const zoom8 = tilesAround([[HERE]], 0, 8).at(-1);
    if (!zoom8) throw new Error("no tile");
    await expect(coversPoint(db, HERE)).resolves.toBe(false);
    await download(db, 1, { active: pack("v1", 1) });
    await store(db, "v1-map", bytes(1), "basemap", zoom8);
    await expect(coversPoint(db, HERE)).resolves.toBe(true);
    await expect(coversPoint(db, [151.2, -33.87])).resolves.toBe(false); // Sydney
    await store(db, "v1-map", bytes(), "basemap", zoom8); // the source has nothing there: nothing to draw
    await expect(coversPoint(db, HERE)).resolves.toBe(false);
  });
});
