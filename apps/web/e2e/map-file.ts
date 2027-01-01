// Map files made for tests, so nothing is fetched from the real tile server, and a look at what a map has drawn.
import type { Locator, Page } from "@playwright/test";

/** A vector tile that is one square polygon over the whole tile, in the layer `name` (five letters). */
export const squareTile = (name: "water" | "earth") => [26, 32, 10, 5, ...Buffer.from(name), 18, 18, 24, 3, 34, 14, 9, 0, 0, 26, 128, 64, 0, 0, 128, 64, 255, 63, 0, 15, 40, 128, 32, 120, 2];

/** A whole PMTiles map file in a few hundred bytes: the same land tile at every zoom from 0 to 14.
 * Each zoom has its own copy, so a request's byte range says which zoom it's for. */
export function landArchive(): Buffer {
  const varint = (n: number): number[] => (n < 128 ? [n] : [(n % 128) | 128, ...varint(Math.floor(n / 128))]);
  const tile = squareTile("earth");
  // One entry per zoom, standing for all its tiles: the count, then every id (as steps), run length, byte length and
  // offset (1 for the start, 0 for straight after the one before).
  const zooms = Array.from({ length: 15 }, (_, z) => z);
  const directory = [zooms.length, ...zooms.flatMap((z) => varint(z && 4 ** (z - 1))), ...zooms.flatMap((z) => varint(4 ** z)), ...zooms.map(() => tile.length), ...zooms.map((z) => (z ? 0 : 1))];
  const header = Buffer.alloc(127);
  header.write("PMTiles");
  header[7] = 3;
  const at = [127, directory.length, 0, 0, 0, 0, 127 + directory.length, tile.length * zooms.length];
  for (const [i, n] of at.entries()) header.writeBigUInt64LE(BigInt(n), 8 + i * 8);
  header.set([1, 1, 1, 1, 0, 14], 96); // clustered, no compression, vector tiles, zoom 0 to 14
  for (const [i, deg] of [140, -40, 155, -28].entries()) header.writeInt32LE(deg * 1e7, 102 + i * 4);
  return Buffer.concat([header, Buffer.from(directory), ...zooms.map(() => Buffer.from(tile))]);
}

/** Whether the map's pixel at this share of its width and height is `colour` (a CSS colour or token). */
export async function pixelIs(page: Page, map: Locator, x: number, y: number, colour: string): Promise<boolean> {
  const png = (await map.screenshot()).toString("base64");
  return page.evaluate(
    async ({ png, x, y, colour }) => {
      const image = await createImageBitmap(await (await fetch(`data:image/png;base64,${png}`)).blob());
      const g = new OffscreenCanvas(image.width, image.height).getContext("2d");
      if (!g) return false;
      g.drawImage(image, 0, 0);
      const got = g.getImageData(Math.floor(image.width * x), Math.floor(image.height * y), 1, 1).data;
      g.fillStyle = colour.startsWith("--") ? getComputedStyle(document.documentElement).getPropertyValue(colour).trim() : colour;
      g.fillRect(0, 0, 1, 1);
      const want = g.getImageData(0, 0, 1, 1).data;
      return [0, 1, 2].every((i) => Math.abs((got[i] ?? 0) - (want[i] ?? 0)) <= 3);
    },
    { png, x, y, colour },
  );
}
