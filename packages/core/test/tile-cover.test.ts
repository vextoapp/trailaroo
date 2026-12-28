import { describe, expect, it } from "vitest";
import { distanceM, type Position } from "../src/geo";
import { CORRIDOR_M, type Tile, tilesAround } from "../src/tile-cover";

const HERE: Position = [149.13, -35.28];
/** The zoom-14 tile holding a point, worked out apart from the code under test. */
const at14 = ([lon, lat]: Position): Tile => {
  const n = 2 ** 14, r = (lat * Math.PI) / 180;
  return [14, Math.floor(((lon + 180) / 360) * n), Math.floor(((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2) * n)];
};
const keys = (tiles: Tile[]) => new Set(tiles.map((t) => t.join("/")));
const has = (tiles: Tile[], p: Position) => keys(tiles).has(at14(p).join("/"));
/** `km` north and east of `HERE`. */
const away = (north: number, east: number): Position => [HERE[0] + (east * 1000) / (111_195 * Math.cos((HERE[1] * Math.PI) / 180)), HERE[1] + (north * 1000) / 111_195];

describe("tilesAround", () => {
  it("includes each zoom from 0 to the maximum", () => {
    const tiles = tilesAround([[HERE]], CORRIDOR_M, 14);
    expect([...new Set(tiles.map(([z]) => z))]).toEqual(Array.from({ length: 15 }, (_, z) => z));
    expect(tiles.filter(([z]) => z === 0)).toEqual([[0, 0, 0]]);
  });

  it("reaches 5 km either side", () => {
    const tiles = tilesAround([[HERE]], CORRIDOR_M, 14);
    for (const p of [away(4.9, 0), away(-4.9, 0), away(0, 4.9), away(0, -4.9)]) expect(has(tiles, p)).toBe(true);
    for (const p of [away(15, 0), away(-15, 0), away(0, 15), away(0, -15)]) expect(has(tiles, p)).toBe(false);
  });

  it("covers the middle of a long straight stretch", () => {
    const end = away(0, 20);
    expect(distanceM(HERE, end)).toBeGreaterThan(19_900);
    expect(has(tilesAround([[HERE, end]], CORRIDOR_M, 14), away(0, 10))).toBe(true);
  });

  it("never repeats a tile", () => {
    const tiles = tilesAround([[HERE, away(0, 3)], [away(0, 1), away(2, 1)]], CORRIDOR_M, 14);
    expect(keys(tiles).size).toBe(tiles.length);
  });
});
