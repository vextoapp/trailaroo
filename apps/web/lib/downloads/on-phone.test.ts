import "fake-indexeddb/auto"; // before Dexie, which looks for IndexedDB as it loads
import { afterEach, describe, expect, it, vi } from "vitest";
import { type Download, openDownloads, type Pack, readDownloads } from "./db";
import type { Entry } from "./index-store";
import { itemsOf, nameFromSlug, storedBytes } from "./on-phone";

const pack: Pack = { basemap: "1", terrain: "1", tiles: [], files: [], trail: { slug: "a-walk-1", name: "A Walk", lines: [[[149, -35]]], lengthM: 1, start: [149, -35] }, bytes: 6_000_000, at: 1 };
const row = (over: Partial<Download> = {}): Download => ({ osmId: 1, slug: "a-walk-1", name: "A Walk", active: pack, addedAt: 1, ...over });
const said = (over: Partial<Entry> = {}): Entry => ({ osmId: 1, slug: "a-walk-1", state: "ready", ...over });
const stateOf = (rows: Download[], listed: Entry[]) => itemsOf(rows, listed).map((i) => i.entry.state);

describe("itemsOf", () => {
  it("shows the newest first, each with its size", () => {
    const items = itemsOf([row(), row({ osmId: 2, slug: "b-walk-2", name: "B Walk", addedAt: 2, active: { ...pack, bytes: 7 } })], []);
    expect(items.map((i) => [i.name, i.entry.bytes])).toEqual([["B Walk", 7], ["A Walk", 6_000_000]]);
  });

  it("works out the state from the database when the quick list is lost", () => {
    expect(stateOf([row(), row({ osmId: 2, active: undefined, stop: "failed" }), row({ osmId: 3, broken: true })], [])).toEqual(["ready", "failed", "broken"]);
  });

  it("takes what's running, and what was found out, from the quick list", () => {
    expect(stateOf([row({ newerMap: true })], [said({ state: "updating" })])).toEqual(["updating"]);
    expect(stateOf([row()], [said({ state: "broken" })])).toEqual(["broken"]);
  });

  it("never lets an old quick list say that a copy works when the database says it doesn't", () => {
    expect(stateOf([row({ broken: true })], [said()])).toEqual(["broken"]);
    expect(stateOf([row({ active: undefined })], [said({ state: "newer-map" })])).toEqual(["waiting"]);
  });

  it("never lets an old quick list hide a copy that works", () => {
    for (const state of ["waiting", "downloading", "paused", "failed", "no-room"] as const) expect(stateOf([row()], [said({ state })])).toEqual(["ready"]);
    expect(stateOf([row({ newerMap: true })], [said({ state: "waiting" })])).toEqual(["newer-map"]);
    expect(stateOf([row({ broken: true })], [said({ state: "downloading" })])).toEqual(["downloading"]); // a repair
  });

  it("shows one that had no room to begin, which has no row, but nothing else the database doesn't have", () => {
    const items = itemsOf([], [said({ state: "no-room" }), said({ osmId: 2 })]);
    expect(items).toEqual([{ osmId: 1, slug: "a-walk-1", name: undefined, entry: said({ state: "no-room" }) }]);
  });

  it("has no name for one whose details haven't been fetched", () => {
    expect(itemsOf([row({ name: "a-walk-1", active: undefined })], [])[0]?.name).toBeUndefined();
  });
});

it("makes a name from an address when that's all there is", () => {
  expect(nameFromSlug("hermitage-foreshore-walk-1459181")).toBe("Hermitage foreshore walk");
});

describe("storedBytes", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("counts every stored piece once, however many downloads use it", async () => {
    const files: Record<string, string[]> = { "offline-pages-v1": ["12345"], "offline-app-v1": ["123", "1"], "offline-map-v1": ["1234"], "another-cache": ["123456789"] };
    vi.stubGlobal("caches", {
      open: async (name: string) => ({ keys: async () => (files[name] ?? []).map((_, i) => i), match: async (i: number) => new Response(files[name]?.[i]) }),
    });
    const db = openDownloads("stored-bytes-test");
    await db.downloads.bulkPut([row({ active: { ...pack, tiles: ["x", "y"] } }), row({ osmId: 2, active: { ...pack, tiles: ["x"] } })]);
    await db.tiles.bulkPut([{ key: "x", data: new ArrayBuffer(100) }, { key: "y", data: new ArrayBuffer(20) }, { key: "empty", data: new ArrayBuffer(0) }]);
    expect(await storedBytes(db)).toBe(100 + 20 + 5 + 4 + 4);
    db.close();
  });
});

it("counts the downloads that can't be read, beside the ones that can", async () => {
  const db = openDownloads("damaged-count-test");
  await db.downloads.bulkPut([row(), { osmId: 2 } as Download, { osmId: 3, slug: 7 } as unknown as Download]);
  expect(await readDownloads(db)).toEqual({ rows: [row()], damaged: 2 });
  db.close();
});
