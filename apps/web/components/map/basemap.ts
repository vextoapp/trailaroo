// The basemap shared by every MapLibre map: our own Protomaps and Mapterhorn extracts (never a public tile server),
// the theme's colours, and the pmtiles protocol. Client-only; loaded with a map's lazy chunk.
import { layers, namedFlavor } from "@protomaps/basemaps";
import { ACTIVE_REGION, type Position, t } from "@trailaroo/core/client";
import maplibregl, { type LayerSpecification, type StyleSpecification } from "maplibre-gl";
import { Protocol } from "pmtiles";
import { type DownloadsDb, openDownloads } from "@/lib/downloads/db";
import { withRetries } from "@/lib/downloads/retry-tiles";
import { coversPoint, renewedOnFailure, withStored } from "@/lib/downloads/stored-tiles";
import { TILES_URL } from "@/lib/tiles";

// Basemap (Protomaps) and terrain (Mapterhorn) extracts for the region, on R2 behind the Cloudflare CDN
// (infra/pipelines/tiles.ts). Label fonts and icons are served by this app (public/map).
const BASEMAP = `${TILES_URL}/${ACTIVE_REGION.id}/basemap.pmtiles`;
const TERRAIN = `${TILES_URL}/${ACTIVE_REGION.id}/terrain.pmtiles`;
const [rw, rs, re, rn] = ACTIVE_REGION.bbox;
export const REGION_LIMIT: [number, number, number, number] = [rw - 0.5, rs - 0.5, re + 0.5, rn + 0.5];
const absolute = (url: string) => new URL(url, location.origin).href;

let downloads: DownloadsDb | undefined;
let tiles: ReturnType<typeof withRetries> | undefined;
/** Registers pmtiles:// once: tiles stored on the phone first, then the network. */
export function ensureProtocol(): DownloadsDb {
  if (!downloads) {
    downloads = openDownloads();
    tiles = withRetries(withStored(downloads, renewedOnFailure(() => new Protocol().tile)));
    maplibregl.addProtocol("pmtiles", tiles.action);
  }
  return downloads;
}

/** A map, or undefined in a browser that can't draw one: MapLibre throws with WebGL missing or blocked. */
export function createMap(options: maplibregl.MapOptions): maplibregl.Map | undefined {
  try {
    return new maplibregl.Map(options);
  } catch (error) {
    console.error("map", error);
    return undefined;
  }
}

/** Whether the phone holds map tiles at `at`, so a map there can be drawn with no connection. */
export const storedAt = (at: Position) => coversPoint(ensureProtocol(), at);

/**
 * When signal returns, a map that was built without it or has had an error asks again for what's missing in view, in
 * place, and never loses what it shows. Errors count while the phone says it's online too: on weak signal it does, and a
 * map whose file never answered asks for nothing by itself. `also` runs then too. Returns the function that stops listening.
 */
export function retryWhenBack(map: maplibregl.Map, also?: () => void): () => void {
  let missed = !navigator.onLine;
  let stopped = false;
  map.on("error", () => { missed = true; });
  const back = () => {
    if (!missed) return;
    missed = false;
    for (const id of ["basemap", "terrain"]) {
      const source = map.getSource<maplibregl.VectorTileSource | maplibregl.RasterDEMTileSource>(id);
      if (!source) continue;
      // Its file never answered, so it has no tiles to lose. Otherwise not setUrl: that drops each tile whose reload fails.
      if (!source.tiles) source.setUrl(source.url);
      else
        for (const { canonical: { x, y, z } } of map.coveringTiles(source))
          void tiles?.again(`${source.url}/${z}/${x}/${y}`).then(
            (arrived) => { if (arrived && !stopped) map.refreshTiles(id, [{ x, y, z }]); },
            () => { missed = true; },
          );
    }
    also?.();
  };
  window.addEventListener("online", back);
  return () => {
    stopped = true;
    window.removeEventListener("online", back);
  };
}

export const cssVar = (name: string) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();
export const themeNow = (): "dark" | "light" => (document.documentElement.dataset.theme === "light" ? "light" : "dark");

/**
 * The basemap and terrain sources, the non-symbol layers plus hillshade (`below`), and the label layers (`labels`).
 * The record map puts its own layers between the two, so labels stay on top; trail-map draws labels first, with its layers over them.
 */
export function basemapStyle(): Pick<StyleSpecification, "version" | "glyphs" | "sprite" | "sources"> & { below: LayerSpecification[]; labels: LayerSpecification[] } {
  const theme = themeNow();
  // Protomaps' light and dark flavours, with land and water from the Golden hour tokens.
  const flavor = { ...namedFlavor(theme), earth: cssVar("--map-land"), water: cssVar("--map-water") };
  return {
    version: 8,
    glyphs: `${location.origin}/map/fonts/{fontstack}/{range}.pbf`, // not new URL(): it would escape the braces
    sprite: absolute(`/map/sprites/${theme}`),
    sources: {
      basemap: {
        type: "vector",
        url: `pmtiles://${absolute(BASEMAP)}`,
        attribution: t("credit.map", { protomaps: '<a href="https://protomaps.com">Protomaps</a>', osm: '<a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>' }),
      },
      terrain: {
        type: "raster-dem",
        url: `pmtiles://${absolute(TERRAIN)}`,
        encoding: "terrarium",
        attribution: '<a href="https://mapterhorn.com/attribution">Mapterhorn</a>',
      },
    },
    below: [
      ...layers("basemap", flavor).filter((l) => l.type !== "symbol"),
      { id: "hillshade", type: "hillshade", source: "terrain", paint: { "hillshade-exaggeration": 0.35, "hillshade-shadow-color": cssVar("--map-hillshade") } },
    ],
    labels: layers("basemap", flavor, { lang: "en", labelsOnly: true }),
  };
}
