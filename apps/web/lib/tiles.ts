/** Our CDN for map tiles and trail photos (R2 behind Cloudflare). */
export const TILES_URL = process.env.NEXT_PUBLIC_TILES_URL ?? "https://tiles.trailaroo.com";
/** What every address under `tiles` starts with, ending in one slash. `tiles` can be a host, a folder on one, or a path on `origin`. */
export const tilesPrefix = (tiles: string, origin: string) => new URL(`${tiles.replace(/\/+$/, "")}/`, origin).href;
