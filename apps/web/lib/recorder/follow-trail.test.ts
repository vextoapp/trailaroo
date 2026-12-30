import "fake-indexeddb/auto"; // before Dexie, which looks for IndexedDB as it loads
import { FOLLOW_TRAIL_KEY } from "@trailaroo/core/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as database from "../downloads/db";
import { loadFollowTrail } from "./follow-trail";
import type { KeptTrail } from "./kept-trails";

vi.mock("../downloads/db", async (original) => {
  const real = await original<typeof database>();
  return { ...real, openDownloads: vi.fn(real.openDownloads) };
});

const SLUG = "a-walk-7";
/** `name` says where it came from. */
const trail = (name: string, slug = SLUG): KeptTrail => ({ slug, name, lines: [[[149, -35], [149.01, -35]]], lengthM: 900, start: [149, -35] });
const db = database.openDownloads();
const download = (active: unknown, slug = SLUG) =>
  db.table("downloads").put({ osmId: 7, slug, name: "A", addedAt: 1, active });
const pack = (t: unknown) => ({ basemap: "b", terrain: "t", tiles: [], files: [], bytes: 1, at: 1, trail: t });

const store = new Map<string, string>();
const network = vi.fn<typeof fetch>();
const nameOf = async (slug = SLUG) => (await loadFollowTrail(slug))?.name;

beforeEach(async () => {
  store.clear();
  await db.downloads.clear();
  vi.stubGlobal("localStorage", { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v) });
  network.mockReset().mockImplementation(async () => Response.json(trail("network")));
  vi.stubGlobal("fetch", network);
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe("loadFollowTrail", () => {
  it("uses the kept trail, then the downloaded one, then the network", async () => {
    expect(await nameOf()).toBe("network");
    network.mockClear();
    await download(pack(trail("downloaded")));
    expect(await nameOf()).toBe("downloaded");
    store.set(FOLLOW_TRAIL_KEY, JSON.stringify([trail("kept")]));
    expect(await nameOf()).toBe("kept");
    expect(network).not.toHaveBeenCalled();
  });

  it("finds a download from before the trail was renamed, and follows it under the address asked for", async () => {
    await download(pack(trail("downloaded", "old-name-7")), "old-name-7");
    expect(await loadFollowTrail(SLUG)).toMatchObject({ name: "downloaded", slug: SLUG });
  });

  it("goes to the network for a download that isn't finished or can't be read", async () => {
    await download(undefined);
    expect(await nameOf()).toBe("network");
    await download(pack({ ...trail("damaged"), lines: "?" }));
    expect(await nameOf()).toBe("network");
  });

  it("goes to the network when the phone's database fails", async () => {
    vi.mocked(database.openDownloads).mockImplementationOnce(() => { throw new Error("blocked"); });
    expect(await nameOf()).toBe("network");
  });

  /** The database answers `after` ms from now, or never: with the trail, or with nothing if `empty`. */
  const slow = (after?: number, empty = false) => {
    vi.useFakeTimers();
    const found = empty ? undefined : { osmId: 7, slug: SLUG, name: "A", addedAt: 1, active: pack(trail("downloaded")) };
    const get = () => new Promise((done) => { if (after) setTimeout(() => done(found), after); });
    vi.mocked(database.openDownloads).mockReturnValueOnce({ downloads: { get }, close: () => {} } as unknown as database.DownloadsDb);
  };
  /** The network answers `after` ms from now, or hangs until it's given up on. */
  const slowNetwork = (after?: number) =>
    network.mockImplementation((_, init) => new Promise((done, fail) => {
      if (after) setTimeout(() => done(Response.json(trail("network"))), after);
      init?.signal?.addEventListener("abort", () => fail(init.signal?.reason));
    }));
  /** What came of it and after how many ms, with nothing left running. */
  const timed = async () => {
    const began = Date.now();
    let took = -1;
    const got = nameOf().finally(() => { took = Date.now() - began; });
    for (let ms = 0; ms < 20_000 && took < 0; ms += 100) await vi.advanceTimersByTimeAsync(100);
    const name = await got;
    const signal = network.mock.calls[0]?.[1]?.signal;
    return { name, took, timers: vi.getTimerCount(), request: signal ? signal.aborted : undefined };
  };

  it("takes the download from a slow database while the network hangs", async () => {
    slow(1200);
    slowNetwork();
    expect(await timed()).toEqual({ name: "downloaded", took: 1200, timers: 0, request: true });
  });

  it("goes to the network after a second when the database never answers", async () => {
    slow();
    slowNetwork(500);
    expect(await timed()).toMatchObject({ name: "network", took: 1500, timers: 0 });
  });

  it("gives up after 10 s when neither answers", async () => {
    slow();
    slowNetwork();
    expect(await timed()).toEqual({ name: undefined, took: 10_000, timers: 0, request: true });
  });

  it("with no signal, still takes a slow database's answer", async () => {
    slow(3000);
    network.mockRejectedValue(new TypeError("Failed to fetch"));
    expect(await timed()).toMatchObject({ name: "downloaded", took: 3000, timers: 0 });
  });

  it("waits for a slow network when the trail isn't downloaded", async () => {
    slow(1500, true);
    slowNetwork(6000);
    expect(await timed()).toMatchObject({ name: "network", took: 7000, timers: 0 });
  });

  it("asks the network at once when the database says the trail isn't there", async () => {
    slow(100, true);
    slowNetwork(500);
    expect(await timed()).toMatchObject({ name: "network", took: 600, timers: 0 });
  });

  it("goes to the network when the database's code can't load", async () => {
    vi.resetModules();
    vi.doMock("../downloads/db", () => { throw new Error("no such file"); });
    const { loadFollowTrail: load } = await import("./follow-trail");
    expect((await load(SLUG))?.name).toBe("network");
    vi.doUnmock("../downloads/db");
  });

  it("is undefined when the trail isn't anywhere", async () => {
    network.mockResolvedValue(new Response("not found", { status: 404 }));
    expect(await nameOf()).toBeUndefined();
    expect(await nameOf("no-such-trail")).toBeUndefined();
  });
});
