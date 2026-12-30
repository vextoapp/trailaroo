import { gzipSync } from "node:zlib";
import { zxyToTileId } from "pmtiles";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { hostedMap, MapChanged } from "./map-source";

/** A small but real map file (PMTiles v3): one tile, at zoom 1, column 1, row 1. */
function mapFile(tile: Uint8Array): Uint8Array {
  const directory = new Uint8Array([1, zxyToTileId(1, 1, 1), 1, tile.length, 1]); // entries, then id, run, length, offset + 1
  const header = new DataView(new ArrayBuffer(127));
  new Uint8Array(header.buffer).set(new TextEncoder().encode("PMTiles"));
  header.setUint8(7, 3);
  const at = (offset: number, value: number) => header.setBigUint64(offset, BigInt(value), true);
  at(8, 127); // the root directory
  at(16, directory.length);
  at(56, 127 + directory.length); // the tiles
  at(64, tile.length);
  header.setUint8(97, 1); // the directory isn't compressed
  header.setUint8(98, 2); // tiles are gzipped
  header.setUint8(99, 1);
  header.setUint8(101, 14);
  header.setInt32(102, 1_480_000_000, true);
  return new Uint8Array([...new Uint8Array(header.buffer), ...directory, ...tile]);
}

const { signal } = new AbortController();
const file = mapFile(gzipSync("a tile"));
let etag: string;
const network = vi.fn<(url: string, init: RequestInit) => Promise<Response>>();
beforeEach(() => {
  etag = '"one"';
  network.mockReset().mockImplementation(async (_url, init) => {
    const [, from, to] = /bytes=(\d+)-(\d+)/.exec(new Headers(init.headers).get("range") ?? "") ?? [];
    return new Response(file.slice(Number(from), Number(to) + 1), { status: 206, headers: { ETag: etag } });
  });
  vi.stubGlobal("fetch", network);
});
afterEach(() => vi.unstubAllGlobals());

describe("hostedMap", () => {
  it("reads the version with one byte, past the browser's cache", async () => {
    expect(await hostedMap.version("basemap", signal)).toBe('"one"');
    expect(network.mock.calls).toEqual([["https://tiles.trailaroo.com/act-nsw/basemap.pmtiles", { headers: { range: "bytes=0-0" }, cache: "no-store", signal }]]);
  });

  it("reads the header and the tiles, unpacked, and says when there's no tile", async () => {
    const map = hostedMap.open("basemap", '"one"', signal);
    expect(await map.getHeader()).toMatchObject({ minZoom: 0, maxZoom: 14, minLon: 148 });
    expect(new TextDecoder().decode((await map.getZxy(1, 1, 1))?.data)).toBe("a tile");
    expect(await map.getZxy(1, 0, 0)).toBeUndefined();
    expect(network.mock.calls.every(([, init]) => init.cache === "no-store")).toBe(true);
  });

  it("fails when the file changes, rather than moving to the new version", async () => {
    const map = hostedMap.open("terrain", '"one"', signal);
    await map.getHeader();
    etag = '"two"';
    await expect(map.getZxy(1, 1, 1)).rejects.toBeInstanceOf(MapChanged);
    await expect(map.getZxy(1, 1, 1)).rejects.toBeInstanceOf(MapChanged);
    await expect(hostedMap.open("terrain", '"one"', signal).getHeader()).rejects.toBeInstanceOf(MapChanged);
    network.mockResolvedValue(new Response("", { status: 416 }));
    await expect(hostedMap.open("terrain", '"two"', signal).getHeader()).rejects.toBeInstanceOf(MapChanged);
  });

  it("fails on an error page or an answer without a version", async () => {
    network.mockResolvedValue(new Response("busy", { status: 503 }));
    await expect(hostedMap.version("basemap", signal)).rejects.toThrow("503");
    network.mockResolvedValue(new Response("x", { status: 206 }));
    await expect(hostedMap.version("basemap", signal)).rejects.toThrow("version null");
  });
});
