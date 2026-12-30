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

  /** The database answers `after` ms from now, or never. */
  const slow = (after?: number) => {
    vi.useFakeTimers();
    const get = () => new Promise((done) => { if (after) setTimeout(() => done({ osmId: 7, slug: SLUG, name: "A", addedAt: 1, active: pack(trail("downloaded")) }), after); });
    vi.mocked(database.openDownloads).mockReturnValueOnce({ downloads: { get }, close: () => {} } as unknown as database.DownloadsDb);
  };

  it("goes to the network after a second when the database doesn't answer", async () => {
    slow();
    const got = nameOf();
    await vi.advanceTimersByTimeAsync(1000);
    expect(await got).toBe("network");
  });

  it("with no signal, still takes a slow database's answer", async () => {
    slow(3000);
    network.mockRejectedValue(new TypeError("Failed to fetch"));
    const got = nameOf();
    await vi.advanceTimersByTimeAsync(3000);
    expect(await got).toBe("downloaded");
  });

  it("gives up when neither answers", async () => {
    slow();
    network.mockRejectedValue(new TypeError("Failed to fetch"));
    const got = nameOf();
    await vi.advanceTimersByTimeAsync(5000);
    expect(await got).toBeUndefined();
  });

  it("is undefined when the trail isn't anywhere", async () => {
    network.mockResolvedValue(new Response("not found", { status: 404 }));
    expect(await nameOf()).toBeUndefined();
    expect(await nameOf("no-such-trail")).toBeUndefined();
  });
});
