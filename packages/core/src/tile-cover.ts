// Which map tiles cover a trail: standard Web Mercator squares, [zoom, column, row].
import { distanceM, type Position } from "./geo";

export type Tile = [z: number, x: number, y: number];

/** A download holds the map this far either side of its route. */
export const CORRIDOR_M = 5000;

/** Points this close leave no tile out between them, for any radius that matters here. */
const STEP_M = 1000;
const METRES_PER_DEGREE = 111_195;
const rad = (d: number) => (d * Math.PI) / 180;

/** The line's points, with more added so none are further than STEP_M apart. */
function filledIn(line: Position[]): Position[] {
  return line.flatMap((b, i) => {
    const a = line[i - 1];
    if (!a) return [b];
    const steps = Math.max(1, Math.ceil(distanceM(a, b) / STEP_M));
    return Array.from({ length: steps }, (_, k): Position => [a[0] + ((b[0] - a[0]) * (k + 1)) / steps, a[1] + ((b[1] - a[1]) * (k + 1)) / steps]);
  });
}

/** Every tile at zooms 0 to `maxZoom` touching a `radiusM` box around any point of the lines, each once. */
export function tilesAround(lines: Position[][], radiusM: number, maxZoom: number): Tile[] {
  const points = lines.flatMap(filledIn);
  const tiles: Tile[] = [];
  for (let z = 0; z <= maxZoom; z++) {
    const n = 2 ** z;
    const inside = (i: number) => Math.min(n - 1, Math.max(0, Math.floor(i)));
    const column = (lon: number) => inside(((lon + 180) / 360) * n);
    const row = (lat: number) => inside(((1 - Math.asinh(Math.tan(rad(lat))) / Math.PI) / 2) * n);
    const seen = new Set<number>();
    for (const [lon, lat] of points) {
      const dLat = radiusM / METRES_PER_DEGREE;
      const dLon = dLat / Math.cos(rad(lat));
      for (let x = column(lon - dLon); x <= column(lon + dLon); x++) {
        for (let y = row(lat + dLat); y <= row(lat - dLat); y++) {
          if (seen.has(x * n + y)) continue;
          seen.add(x * n + y);
          tiles.push([z, x, y]);
        }
      }
    }
  }
  return tiles;
}
