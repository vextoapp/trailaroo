"use client";
import { layers, namedFlavor } from "@protomaps/basemaps";
import { ACTIVE_REGION, type Position, t } from "@trailaroo/core";
import type { FeatureCollection } from "geojson";
import maplibregl, { type ExpressionSpecification, type LayerSpecification, type StyleSpecification } from "maplibre-gl";
import "maplibre-gl/dist/maplibre-gl.css";
import { useRouter } from "next/navigation";
import { Protocol } from "pmtiles";
import { useEffect, useRef, useState } from "react";
import type { BBox } from "@/lib/location";
import { HIGHLIGHT_EVENT } from "@/lib/map-events";
import { TILES_URL } from "@/lib/tiles";
import { SCRUB_EVENT } from "./elevation-profile";

// Basemap (Protomaps) and terrain (Mapterhorn) extracts for the region, on R2 behind the Cloudflare CDN
// (infra/pipelines/tiles.ts). Label fonts and icons are served by this app (public/map).
const BASEMAP = `${TILES_URL}/${ACTIVE_REGION.id}/basemap.pmtiles`;
const TERRAIN = `${TILES_URL}/${ACTIVE_REGION.id}/terrain.pmtiles`;
const [rw, rs, re, rn] = ACTIVE_REGION.bbox;
const REGION_LIMIT: [number, number, number, number] = [rw - 0.5, rs - 0.5, re + 0.5, rn + 0.5];
const absolute = (url: string) => new URL(url, location.origin).href;

// Explore: numbered clusters up to zoom 10, start pins up to 12, route lines from 10 (SPEC > Models in use).
const CLUSTER_MAX_ZOOM = 10;
const PIN_MAX_ZOOM = 12;
const LINE_MIN_ZOOM = 10;

const EMPTY: FeatureCollection = { type: "FeatureCollection", features: [] };
const pointFC = (p: Position | null | undefined): FeatureCollection =>
  p ? { type: "FeatureCollection", features: [{ type: "Feature", properties: {}, geometry: { type: "Point", coordinates: p } }] } : EMPTY;

export type MapTrail = { slug: string; start: Position };
const startsFC = (trails: readonly MapTrail[]): FeatureCollection => ({
  type: "FeatureCollection",
  features: trails.map((x) => ({ type: "Feature", properties: { slug: x.slug }, geometry: { type: "Point", coordinates: x.start } })),
});
const inSlugs = (trails: readonly MapTrail[]): ExpressionSpecification => ["in", ["get", "slug"], ["literal", trails.map((x) => x.slug)]];
const isSlug = (slug: string | null): ExpressionSpecification => ["==", ["get", "slug"], slug ?? ""];

/** Lights up the highlighted trail's route and start. */
function showHighlight(map: maplibregl.Map, node: HTMLElement, { trails, hl }: ExploreState): void {
  node.dataset.highlight = hl ?? "";
  if (!map.getLayer("trail-hl")) return;
  map.setFilter("trail-hl", isSlug(hl));
  map.getSource<maplibregl.GeoJSONSource>("hl")?.setData(pointFC(trails.find((x) => x.slug === hl)?.start));
}

/** Puts Explore's list on the map: start pins, route lines, the count on the canvas, and the highlight if its trail is still shown. */
function showTrails(map: maplibregl.Map, node: HTMLElement, state: ExploreState): ExploreState {
  const next = { ...state, hl: state.trails.some((x) => x.slug === state.hl) ? state.hl : null };
  node.dataset.trailCount = String(next.trails.length);
  if (map.getSource("starts")) {
    map.getSource<maplibregl.GeoJSONSource>("starts")?.setData(startsFC(next.trails));
    for (const id of ["trail-casing", "trail-line"]) map.setFilter(id, inSlugs(next.trails));
  }
  showHighlight(map, node, next);
  return next;
}

let protocolAdded = false;
function ensureProtocol() {
  if (protocolAdded) return;
  maplibregl.addProtocol("pmtiles", new Protocol().tile);
  protocolAdded = true;
}

const cssVar = (name: string) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();
const themeNow = (): "dark" | "light" => (document.documentElement.dataset.theme === "light" ? "light" : "dark");

type ExploreState = { trails: readonly MapTrail[]; hl: string | null };

function buildStyle(data: string | FeatureCollection, scrub: FeatureCollection, explore?: ExploreState): StyleSpecification {
  const theme = themeNow();
  // Protomaps' light and dark flavours, with land and water from the Golden hour tokens.
  const flavor = { ...namedFlavor(theme), earth: cssVar("--map-land"), water: cssVar("--map-water") };
  const lineZoom = explore ? { minzoom: LINE_MIN_ZOOM, filter: inSlugs(explore.trails) } : {};
  const exploreLayers: LayerSpecification[] = explore
    ? [
        { id: "trail-hl", type: "line", source: "trails", filter: isSlug(explore.hl), layout: { "line-cap": "round", "line-join": "round" }, paint: { "line-color": cssVar("--focus"), "line-width": ["interpolate", ["linear"], ["zoom"], 9, 4, 15, 8] } },
        { id: "clusters", type: "circle", source: "starts", filter: ["has", "point_count"], paint: { "circle-color": cssVar("--accent"), "circle-stroke-width": 3, "circle-stroke-color": cssVar("--map-route-casing"), "circle-radius": ["step", ["get", "point_count"], 16, 10, 20, 50, 26] } },
        { id: "cluster-count", type: "symbol", source: "starts", filter: ["has", "point_count"], layout: { "text-field": ["get", "point_count_abbreviated"], "text-font": ["Noto Sans Medium"], "text-size": 13, "text-allow-overlap": true }, paint: { "text-color": cssVar("--accent-contrast") } },
        { id: "start-pin", type: "circle", source: "starts", maxzoom: PIN_MAX_ZOOM, filter: ["!", ["has", "point_count"]], paint: { "circle-radius": 7, "circle-color": cssVar("--route"), "circle-stroke-width": 3, "circle-stroke-color": cssVar("--map-route-casing") } },
        { id: "start-hl", type: "circle", source: "hl", paint: { "circle-radius": 10, "circle-color": cssVar("--focus"), "circle-stroke-width": 4, "circle-stroke-color": cssVar("--map-route-casing") } },
      ]
    : [];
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
      trails: { type: "geojson", data },
      scrub: { type: "geojson", data: scrub },
      ...(explore && {
        starts: { type: "geojson", data: startsFC(explore.trails), cluster: true, clusterMaxZoom: CLUSTER_MAX_ZOOM, clusterRadius: 50 },
        hl: { type: "geojson", data: pointFC(explore.trails.find((x) => x.slug === explore.hl)?.start) },
      }),
    },
    layers: [
      ...layers("basemap", flavor).filter((l) => l.type !== "symbol"),
      { id: "hillshade", type: "hillshade", source: "terrain", paint: { "hillshade-exaggeration": 0.35, "hillshade-shadow-color": cssVar("--map-hillshade") } },
      ...layers("basemap", flavor, { lang: "en", labelsOnly: true }),
      { id: "trail-casing", type: "line", source: "trails", ...lineZoom, layout: { "line-cap": "round", "line-join": "round" }, paint: { "line-color": cssVar("--map-route-casing"), "line-width": ["interpolate", ["linear"], ["zoom"], 9, 4, 15, 9] } },
      { id: "trail-line", type: "line", source: "trails", ...lineZoom, layout: { "line-cap": "round", "line-join": "round" }, paint: { "line-color": cssVar("--route"), "line-width": ["interpolate", ["linear"], ["zoom"], 9, 2, 15, 5] } },
      ...exploreLayers,
      { id: "scrub-dot", type: "circle", source: "scrub", paint: { "circle-radius": 8, "circle-color": cssVar("--focus"), "circle-stroke-width": 4, "circle-stroke-color": cssVar("--map-route-casing") } },
    ],
  };
}

type Props =
  | { mode: "all"; label: string; trails: readonly MapTrail[]; focus: BBox; onArea: (bbox: BBox) => void }
  | { mode: "one"; label: string; lines: [number, number][][]; bbox: [number, number, number, number] };

/** MapLibre map of all trails (Explore) or one trail (trail page). Client-only, loaded lazily. */
export default function TrailMap(props: Props) {
  const el = useRef<HTMLElement>(null);
  const mapRef = useRef<maplibregl.Map>(null);
  const router = useRouter();
  const [ready, setReady] = useState(false);
  const [offline, setOffline] = useState(false);
  const [areaButton, setAreaButton] = useState(false);
  // Latest Explore props, read by map callbacks and the theme rebuild without re-creating the map.
  const explore = useRef<ExploreState>({ trails: props.mode === "all" ? props.trails : [], hl: null });
  const latest = useRef(props);
  const fittedTo = useRef(""); // the focus box the map last fitted to
  latest.current = props;

  // Re-create the map when the connection comes back.
  useEffect(() => {
    const back = () => setOffline(false);
    window.addEventListener("online", back);
    return () => window.removeEventListener("online", back);
  }, []);

  // biome-ignore lint/correctness/useExhaustiveDependencies: create the map once per mount (and again after reconnecting)
  useEffect(() => {
    const node = el.current;
    if (!node) return;
    if (!navigator.onLine) { setOffline(true); return; }
    ensureProtocol();
    const all = props.mode === "all";
    const data: string | FeatureCollection = all
      ? "/trails.geojson"
      : { type: "FeatureCollection", features: [{ type: "Feature", properties: {}, geometry: { type: "MultiLineString", coordinates: props.lines } }] };
    const map = new maplibregl.Map({
      container: node,
      style: buildStyle(data, EMPTY, all ? explore.current : undefined),
      bounds: props.mode === "one" ? props.bbox : props.focus,
      fitBoundsOptions: { padding: 40 },
      maxBounds: REGION_LIMIT,
      minZoom: 8,
      maxZoom: 17,
      attributionControl: { compact: true },
      cooperativeGestures: !all,
    });
    mapRef.current = map;
    const listeners = new AbortController(); // DOM listeners added below, removed with the map
    if (props.mode === "all") fittedTo.current = props.focus.join();
    map.addControl(new maplibregl.NavigationControl({ showCompass: false }), "top-right");
    // The box can still be settling when the map starts (fonts, lazy load); keep the canvas matched to it.
    const resize = new ResizeObserver(() => map.resize());
    resize.observe(node);
    map.on("load", () => {
      // The list may have changed while the style loaded (also after reconnecting): draw what it shows now.
      if (all) explore.current = showTrails(map, node, explore.current);
      setReady(true);
    });
    map.on("error", (e) => {
      if (!navigator.onLine && !map.loaded()) setOffline(true);
      console.error("map", e.error);
    });

    if (all) {
      node.dataset.trailCount = String(explore.current.trails.length);
      const open = (e: maplibregl.MapLayerMouseEvent) => {
        const slug = e.features?.[0]?.properties?.slug;
        if (typeof slug === "string") router.push(`/trails/${slug}`);
      };
      map.on("click", "trail-line", open);
      map.on("click", "start-pin", open);
      map.on("click", "clusters", async (e) => {
        const f = e.features?.[0];
        const id = f?.properties?.cluster_id;
        if (!f || typeof id !== "number" || f.geometry.type !== "Point") return;
        const zoom = await map.getSource<maplibregl.GeoJSONSource>("starts")?.getClusterExpansionZoom(id);
        map.easeTo({ center: f.geometry.coordinates as [number, number], zoom });
      });
      for (const layer of ["trail-line", "start-pin", "clusters"]) {
        map.on("mouseenter", layer, () => { map.getCanvas().style.cursor = "pointer"; });
        map.on("mouseleave", layer, () => { map.getCanvas().style.cursor = ""; });
      }
      // "Search this area" appears only after the person moves the map themselves (drag, pinch, wheel or keys),
      // never after it fits itself to a chosen place. MapLibre marks drags and its zoom buttons, but not wheel zooms
      // or our cluster zoom, so also watch input on the map: a pointer down or just released, a wheel or a key.
      let pointerDown = false;
      let lastInput = 0;
      const input = () => { lastInput = performance.now(); };
      const { signal } = listeners;
      node.addEventListener("pointerdown", () => { pointerDown = true; }, { signal });
      window.addEventListener("pointerup", () => { if (pointerDown) input(); pointerDown = false; }, { signal });
      node.addEventListener("wheel", input, { passive: true, signal });
      node.addEventListener("keydown", input, { signal });
      let byPerson = false;
      map.on("movestart", (e) => {
        byPerson = ("originalEvent" in e && Boolean(e.originalEvent)) || pointerDown || performance.now() - lastInput < 300;
      });
      const markCenter = () => {
        const c = map.getCenter();
        node.dataset.center = `${c.lng.toFixed(4)},${c.lat.toFixed(4)}`;
      };
      map.on("moveend", () => {
        markCenter();
        if (byPerson) setAreaButton(true);
        byPerson = false;
      });
      markCenter();
    }

    // The elevation profile moves a dot along the route (components/elevation-profile.tsx).
    let scrubAt: Position | null = null;
    const onScrub = (e: Event) => {
      scrubAt = (e as CustomEvent<Position | null>).detail;
      map.getSource<maplibregl.GeoJSONSource>("scrub")?.setData(pointFC(scrubAt));
    };
    // Explore's list highlights the hovered or focused card's route.
    const onHighlight = (e: Event) => {
      explore.current = { ...explore.current, hl: (e as CustomEvent<string | null>).detail };
      showHighlight(map, node, explore.current);
    };
    window.addEventListener(SCRUB_EVENT, onScrub);
    if (all) window.addEventListener(HIGHLIGHT_EVENT, onHighlight);
    const onTheme = () => map.setStyle(buildStyle(data, pointFC(scrubAt), all ? explore.current : undefined));
    window.addEventListener("themechange", onTheme);
    return () => {
      window.removeEventListener("themechange", onTheme);
      window.removeEventListener(SCRUB_EVENT, onScrub);
      window.removeEventListener(HIGHLIGHT_EVENT, onHighlight);
      resize.disconnect();
      listeners.abort();
      map.remove();
      mapRef.current = null;
    };
  }, [offline]);

  // Explore: the map shows exactly the trails the list shows.
  const trails = props.mode === "all" ? props.trails : undefined;
  useEffect(() => {
    if (!trails) return;
    explore.current = { ...explore.current, trails };
    const map = mapRef.current;
    if (map && el.current) explore.current = showTrails(map, el.current, explore.current);
  }, [trails]);

  // Explore: a newly chosen location moves the map there.
  const focusKey = props.mode === "all" ? props.focus.join() : "";
  useEffect(() => {
    const p = latest.current;
    if (p.mode !== "all" || !mapRef.current || fittedTo.current === focusKey) return;
    fittedTo.current = focusKey;
    mapRef.current.fitBounds(p.focus, { padding: 40, maxZoom: 13 });
  }, [focusKey]);

  const searchArea = () => {
    const map = mapRef.current;
    const p = latest.current;
    if (!map || p.mode !== "all") return;
    const [[w, s], [e, n]] = map.getBounds().toArray();
    p.onArea([w, s, e, n] as BBox);
    setAreaButton(false);
  };

  return (
    <>
      <link rel="preconnect" href={TILES_URL} crossOrigin="anonymous" />
      <section ref={el} className="map-canvas" aria-label={props.label} />
      {areaButton && (
        <div className="map-top">
          <button type="button" className="btn" onClick={searchArea}>{t("map.searchArea")}</button>
        </div>
      )}
      {!ready && <p className="map-status" aria-hidden={!offline}>{t(offline ? "map.offline" : "map.loading")}</p>}
    </>
  );
}
