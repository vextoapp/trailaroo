// Reads our hosted map files for a download, one version at a time. Load only from lazy chunks: pmtiles stays out of
// first-load JS.
import { ACTIVE_REGION } from "@trailaroo/core/client";
import { PMTiles } from "pmtiles";
import { TILES_URL } from "../tiles";
import type { MapFile } from "./db";

/** The map file on the server isn't the version asked for any more. */
export class MapChanged extends Error {
  override name = "MapChanged";
}

export type MapSource = {
  /** The version (ETag) the server has now. */
  version(file: MapFile, signal: AbortSignal): Promise<string>;
  /** Reads that version only: any answer from another one fails with MapChanged. After a failure, open it again. */
  open(file: MapFile, version: string, signal: AbortSignal): Pick<PMTiles, "getHeader" | "getZxy">;
};

/** `length` bytes of the file. Never from the browser's cache: that can hold yesterday's version, and would store every tile twice. */
async function part(file: MapFile, from: number, length: number, signal: AbortSignal): Promise<{ response: Response; etag: string }> {
  const range = `bytes=${from}-${from + length - 1}`;
  const response = await fetch(`${TILES_URL}/${ACTIVE_REGION.id}/${file}.pmtiles`, { headers: { range }, cache: "no-store", signal });
  if (response.status === 416) throw new MapChanged(`${file} is shorter now`);
  const etag = response.headers.get("ETag");
  if (response.status !== 206 || !etag) throw new Error(`HTTP ${response.status}, version ${etag} for ${file}`);
  return { response, etag };
}

export const hostedMap: MapSource = {
  version: async (file, signal) => (await part(file, 0, 1, signal)).etag,
  open: (file, version, signal) =>
    // Its own source, not a URL: with a URL, pmtiles answers a changed file by moving to the new version without saying.
    new PMTiles({
      getKey: () => file,
      getBytes: async (from, length, own) => {
        const { response, etag } = await part(file, from, length, own ?? signal);
        if (etag !== version) throw new MapChanged(`${file} is now ${etag}`);
        return { data: await response.arrayBuffer(), etag };
      },
    }),
};
