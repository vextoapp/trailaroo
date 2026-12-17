import type { Position } from "@trailaroo/core/geo";
import { terrariumAt, tileFor } from "@trailaroo/core/terrarium";
import { PMTiles } from "pmtiles";
import sharp from "sharp";

/** Ground height from our own terrain extract. Null means this place has no terrain data. */
export type Terrain = { elevationAt(p: Position): Promise<number | null> };

const Z = 12;
type Decoded = { data: Uint8Array; size: number; channels: number } | null;

/** Terrain from zoom-12 Terrarium tiles. `getTile` hands back an image file's bytes, or null where the extract has no tile. */
export function createTerrain(getTile: (z: number, x: number, y: number) => Promise<Uint8Array | null>, o: { cacheTiles?: number } = {}): Terrain {
  const limit = o.cacheTiles ?? 256;
  const cache = new Map<string, Promise<Decoded>>(); // insertion order = least recently used first
  const load = async (x: number, y: number): Promise<Decoded> => {
    const bytes = await getTile(Z, x, y);
    if (!bytes) return null;
    const { data, info } = await sharp(bytes).raw().toBuffer({ resolveWithObject: true });
    return { data, size: info.width, channels: info.channels };
  };
  const tile = (x: number, y: number) => {
    const key = `${x}/${y}`;
    let t = cache.get(key);
    if (t) {
      cache.delete(key);
    } else {
      t = load(x, y);
      t.catch(() => cache.delete(key)); // a failed read is retried next time, not remembered
      if (cache.size >= limit) cache.delete(cache.keys().next().value as string);
    }
    cache.set(key, t);
    return t;
  };
  return {
    async elevationAt(p) {
      const { x, y, fx, fy } = tileFor(p, Z);
      const t = await tile(x, y);
      return t ? terrariumAt(t.data, t.size, t.channels, fx, fy) : null;
    },
  };
}

/** Terrain read by range request from a PMTiles extract at `url` (the R2 file `pnpm data:tiles` builds). */
export function pmtilesTerrain(url: string): Terrain {
  const archive = new PMTiles(url);
  return createTerrain(async (z, x, y) => {
    const res = await archive.getZxy(z, x, y);
    return res ? new Uint8Array(res.data) : null;
  });
}
