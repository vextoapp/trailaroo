/**
 * Elevation from Mapterhorn terrain (https://mapterhorn.com, © Mapterhorn and its sources).
 * Reads only the zoom-12 tiles a route touches from Mapterhorn's public PMTiles by range request,
 * caches them in .data/terrain, and decodes Terrarium-encoded WebP with sharp. Pipeline only.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { PMTiles } from "pmtiles";
import sharp from "sharp";
import type { Position } from "../../packages/core/src/geo";
import { terrariumAt, tileFor } from "../../packages/core/src/terrarium";

const URL_PLANET = "https://download.mapterhorn.com/planet.pmtiles";
const Z = 12;
const CACHE = ".data/terrain";
mkdirSync(CACHE, { recursive: true });
const archive = new PMTiles(URL_PLANET);
type Tile = { size: number; data: Buffer; channels: number };
const tiles = new Map<string, Promise<Tile | null>>();

async function loadTile(x: number, y: number): Promise<Tile | null> {
  const file = `${CACHE}/${Z}-${x}-${y}.webp`;
  let bytes: Buffer;
  if (existsSync(file)) bytes = readFileSync(file);
  else {
    const res = await archive.getZxy(Z, x, y);
    if (!res) return null;
    bytes = Buffer.from(res.data);
    writeFileSync(file, bytes);
  }
  const { data, info } = await sharp(bytes).raw().toBuffer({ resolveWithObject: true });
  return { size: info.width, data, channels: info.channels };
}

const tile = (x: number, y: number) => {
  const key = `${x}/${y}`;
  let t = tiles.get(key);
  if (!t) { t = loadTile(x, y); tiles.set(key, t); }
  return t;
};

/** Elevation in metres at a point, bilinearly interpolated. Null where there's no terrain tile. */
export async function elevationAt(p: Position): Promise<number | null> {
  const { x, y, fx, fy } = tileFor(p, Z);
  const t = await tile(x, y);
  return t ? terrariumAt(t.data, t.size, t.channels, fx, fy) : null;
}
