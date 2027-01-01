"use client";
import type { Poi, SurfaceKind } from "@trailaroo/core";
import type { ApiCondition } from "@trailaroo/core/api";
import { formatDistance, type Position, type Steepness, t } from "@trailaroo/core/client";
import { type WaterStatus, waterStatus } from "@trailaroo/core/community-conditions";
import { ot } from "@trailaroo/core/offline-i18n";
import type { FeatureCollection } from "geojson";
import maplibregl, { type ExpressionSpecification, type LayerSpecification, type StyleSpecification } from "maplibre-gl";
import "maplibre-gl/dist/maplibre-gl.css";
import { useRouter } from "next/navigation";
import { type MouseEvent, type Ref, useEffect, useMemo, useRef, useState } from "react";
import { canDownload } from "@/lib/downloads/index-store";
import { WAIT_MS } from "@/lib/downloads/stored-tiles";
import type { BBox } from "@/lib/location";
import { CONDITIONS_EVENT, HIGHLIGHT_EVENT, type SharedConditions, sharedConditions } from "@/lib/map-events";
import { SURFACE_COLOUR } from "@/lib/surface-colours";
import { TILES_URL } from "@/lib/tiles";
import { useHeld } from "./downloads/use-held";
import { SCRUB_EVENT } from "./elevation-profile";
import type { Photo } from "./home-photos";
import { basemapStyle, createMap, cssVar, ensureProtocol, REGION_LIMIT, retryWhenBack, storedAt } from "./map/basemap";
import { PhotoCredit } from "./photo-credit";
import type { Flight, FlyState } from "./trail/flyover";

// Explore: numbered clusters up to zoom 10, start pins up to 12, route lines from 10 (SPEC > Models in use).
const CLUSTER_MAX_ZOOM = 10;
const PIN_MAX_ZOOM = 12;
const LINE_MIN_ZOOM = 10;

const EMPTY: FeatureCollection = { type: "FeatureCollection", features: [] };
const pointFC = (p: Position | null | undefined): FeatureCollection =>
  p ? { type: "FeatureCollection", features: [{ type: "Feature", properties: {}, geometry: { type: "Point", coordinates: p } }] } : EMPTY;

/** `closed`: NSW NPWS lists the trail as closed (core's trailSafety); its start pin is the danger ring with a cross. */
export type MapTrail = { slug: string; start: Position; closed?: boolean };
const startsFC = (trails: readonly MapTrail[]): FeatureCollection => ({
  type: "FeatureCollection",
  features: trails.map((x) => ({ type: "Feature", properties: { slug: x.slug, closed: Boolean(x.closed) }, geometry: { type: "Point", coordinates: x.start } })),
});
const closedCount = (trails: readonly MapTrail[]) => String(trails.filter((x) => x.closed).length);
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
  node.dataset.closedCount = closedCount(next.trails);
  if (map.getSource("starts")) {
    map.getSource<maplibregl.GeoJSONSource>("starts")?.setData(startsFC(next.trails));
    for (const id of ["trail-casing", "trail-line"]) map.setFilter(id, inSlugs(next.trails));
  }
  showHighlight(map, node, next);
  return next;
}

type ExploreState = { trails: readonly MapTrail[]; hl: string | null };

export type RouteColour = "plain" | "steepness" | "surface";
const COLOURS: RouteColour[] = ["plain", "steepness", "surface"];
type Run<K> = { kind: K; line: Position[] };
/** One trail's extras, all worked out on the server (page.tsx). */
type OneTrail = {
  slug: string;
  start: Position;
  pois: Poi[];
  /** In route order (page.tsx), for the photo tour. */
  photos: (Photo & { at: Position })[];
  colour: { steepness: Run<Steepness>[]; surface: Run<SurfaceKind>[] };
  /** The page's copy of the hiker reports; the Conditions list shares fresher ones (CONDITIONS_EVENT). */
  conditions: ApiCondition[];
};
/** Each water point's live hiker report, by OSM id (waterStatus). */
type Water = Map<string, WaterStatus>;
/** Flyover and photo tour labels, from the trail page's server catalogue like MapColourLabels. */
export type TourLabels = {
  flyover: string; photoTour: string; play: string; pause: string; stop: string; progress: string; routeInWords: string; still: string;
  playing: string; paused: string; finished: string; photo: string; previous: string; next: string; close: string;
  photoStatus: string; previousShort: string; nextShort: string; closeShort: string;
};
type FlyoverCode = typeof import("./trail/flyover");
/** The trail map's fit padding: the colour switch is top left. */
const ONE_PADDING = { top: 76, right: 40, bottom: 40, left: 40 };
/** Labels from the trail page's server catalogue, so it stays out of this chunk. */
export type MapColourLabels = {
  group: string; modes: Record<RouteColour, string>; steepness: Record<Steepness, string>; surface: Record<SurfaceKind, string>;
  water: { key: string; dry: string; water: string };
};

const STEEPNESS_COLOUR: Record<Steepness, string> = { flat: "--grade-flat", moderate: "--grade-moderate", steep: "--grade-steep", "very-steep": "--grade-very-steep" };
const POI_COLOUR: Record<Poi["kind"], string> = { water: "--fam-water", toilets: "--fam-bike", parking: "--fam-snow", shelter: "--fam-vehicle", viewpoint: "--fam-technical" };
/** POI kinds with an icon in the basemap sprite, drawn over their circle. */
const POI_ICON: Partial<Record<Poi["kind"], string>> = { water: "drinking_water", toilets: "toilets" };

const runsFC = <K extends string>(runs: Run<K>[]): FeatureCollection => ({
  type: "FeatureCollection",
  features: runs.map((r) => ({ type: "Feature", properties: { kind: r.kind }, geometry: { type: "LineString", coordinates: r.line } })),
});
/** Points of interest; a water point with a live hiker report carries it as `water` ("dry" or "water") and `report`. */
const poisFC = (pois: Poi[], water: Water): FeatureCollection => ({
  type: "FeatureCollection",
  features: pois.map((p) => {
    const w = p.kind === "water" ? water.get(p.osm) : undefined;
    return { type: "Feature", properties: { kind: p.kind, water: w?.status ?? "", report: w?.reportId ?? "" }, geometry: { type: "Point", coordinates: p.at } };
  }),
});
/** A `match` on the feature's kind; MapLibre's types can't follow a spread of label/output pairs. */
const matchKind = (pairs: [string, string][], fallback: string) =>
  ["match", ["get", "kind"], ...pairs.flat(), fallback] as unknown as ExpressionSpecification;
/** Each kind's colour, from its CSS token. */
const byKind = (colours: Record<string, string>) => matchKind(Object.entries(colours).map(([k, v]) => [k, cssVar(v)]), cssVar("--text-muted"));
const visibleIf = (on: boolean) => (on ? "visible" : "none") as "visible" | "none";

/** Shows the coloured route for the chosen mode (the plain route stays underneath). */
function showColour(map: maplibregl.Map, colour: RouteColour): void {
  for (const mode of ["steepness", "surface"] as const) {
    if (map.getLayer(`colour-${mode}`)) map.setLayoutProperty(`colour-${mode}`, "visibility", visibleIf(colour === mode));
  }
}

/**
 * Icons drawn as SDF strokes, so they take the theme's colour. A chevron for the route's direction (the basemap
 * sprite's "arrow" is a faint grey one-way marker that can't be recoloured and vanishes on the route), and the cross
 * inside a closed trail's start pin (docs/mockups/explore.html).
 */
const ROUTE_ARROW = "route-arrow";
const CLOSED_CROSS = "closed-cross";
const WATER_TICK = "water-tick";
const STROKES: Record<string, [number, number][][]> = {
  [ROUTE_ARROW]: [[[11, 7], [21, 16], [11, 25]]],
  [CLOSED_CROSS]: [[[10, 10], [22, 22]], [[22, 10], [10, 22]]],
  [WATER_TICK]: [[[8, 17], [13, 22], [24, 10]]],
};
function addStrokeIcon(map: maplibregl.Map, id: string): void {
  const size = 32;
  const strokes = STROKES[id];
  const g = document.createElement("canvas").getContext("2d", { willReadFrequently: true });
  if (!strokes || !g || map.hasImage(id)) return;
  g.canvas.width = g.canvas.height = size;
  g.strokeStyle = "#000";
  g.lineWidth = 6;
  g.lineCap = g.lineJoin = "round";
  for (const [first, ...rest] of strokes) {
    g.beginPath();
    if (first) g.moveTo(...first);
    for (const p of rest) g.lineTo(...p);
    g.stroke();
  }
  map.addImage(id, g.getImageData(0, 0, size, size), { sdf: true, pixelRatio: 2 });
}

function oneSources(one: OneTrail, water: Water): StyleSpecification["sources"] {
  return {
    start: { type: "geojson", data: pointFC(one.start) },
    pois: { type: "geojson", data: poisFC(one.pois, water) },
    // Each photo's index, so the photo tour can light up the one it shows.
    photos: { type: "geojson", data: { type: "FeatureCollection", features: one.photos.map((p, i) => ({ type: "Feature", properties: { i }, geometry: { type: "Point", coordinates: p.at } })) } },
    "colour-steepness": { type: "geojson", data: runsFC(one.colour.steepness) },
    "colour-surface": { type: "geojson", data: runsFC(one.colour.surface) },
  };
}

const photoAt = (i: number | null): ExpressionSpecification => ["==", ["get", "i"], i ?? -1];
const HAS_WATER_REPORT: ExpressionSpecification = ["!=", ["get", "water"], ""];

function oneLayers(colour: RouteColour): LayerSpecification[] {
  const width: ExpressionSpecification = ["interpolate", ["linear"], ["zoom"], 9, 2, 15, 5];
  const iconKinds = Object.keys(POI_ICON);
  return [
    { id: "colour-steepness", type: "line", source: "colour-steepness", layout: { "line-cap": "butt", "line-join": "round", visibility: visibleIf(colour === "steepness") }, paint: { "line-color": byKind(STEEPNESS_COLOUR), "line-width": width } },
    { id: "colour-surface", type: "line", source: "colour-surface", layout: { "line-cap": "butt", "line-join": "round", visibility: visibleIf(colour === "surface") }, paint: { "line-color": byKind(SURFACE_COLOUR), "line-width": width } },
    // Direction of travel: ROUTE_ARROW points right, which on a line is the way the line runs.
    { id: "trail-arrows", type: "symbol", source: "trails", layout: { "symbol-placement": "line", "symbol-spacing": 120, "icon-image": ROUTE_ARROW, "icon-size": 1.25, "icon-rotation-alignment": "map", "icon-allow-overlap": true }, paint: { "icon-color": cssVar("--map-route-casing") } },
    { id: "trail-start", type: "circle", source: "start", paint: { "circle-radius": 8, "circle-color": cssVar("--route"), "circle-stroke-width": 3, "circle-stroke-color": "#FFFFFF" } },
    // A water point a hiker reported dry gets a danger ring (docs/mockups/trail.html).
    { id: "trail-pois", type: "circle", source: "pois", paint: { "circle-radius": ["match", ["get", "kind"], iconKinds, 12, 7], "circle-color": byKind(POI_COLOUR), "circle-stroke-width": ["match", ["get", "water"], "dry", 4, 2], "circle-stroke-color": ["match", ["get", "water"], "dry", cssVar("--danger"), cssVar("--map-route-casing")] } },
    { id: "trail-poi-icons", type: "symbol", source: "pois", filter: ["in", ["get", "kind"], ["literal", iconKinds]], layout: { "icon-image": matchKind(Object.entries(POI_ICON), ""), "icon-allow-overlap": true } },
    // And a badge at its top right: a cross on danger for no water, a tick on ok for water.
    { id: "trail-water-badge", type: "circle", source: "pois", filter: HAS_WATER_REPORT, paint: { "circle-radius": 7, "circle-translate": [10, -10], "circle-color": ["match", ["get", "water"], "dry", cssVar("--danger"), cssVar("--ok")], "circle-stroke-width": 2, "circle-stroke-color": cssVar("--surface") } },
    { id: "trail-water-mark", type: "symbol", source: "pois", filter: HAS_WATER_REPORT, layout: { "icon-image": ["match", ["get", "water"], "dry", CLOSED_CROSS, WATER_TICK], "icon-size": 0.4, "icon-allow-overlap": true }, paint: { "icon-translate": [10, -10], "icon-color": cssVar("--surface") } },
    { id: "trail-photos", type: "circle", source: "photos", paint: { "circle-radius": 7, "circle-color": cssVar("--wattle"), "circle-stroke-width": 2, "circle-stroke-color": cssVar("--map-route-casing") } },
    // The photo the tour shows (filter set in TrailMap; none until it starts).
    { id: "trail-photo-hl", type: "circle", source: "photos", filter: photoAt(null), paint: { "circle-radius": 10, "circle-color": cssVar("--wattle"), "circle-stroke-width": 4, "circle-stroke-color": cssVar("--focus") } },
  ];
}

const CLOSED_PIN: ExpressionSpecification = ["all", ["!", ["has", "point_count"]], ["get", "closed"]];

function buildStyle(data: string | FeatureCollection, scrub: FeatureCollection, explore?: ExploreState, one?: { trail: OneTrail; colour: RouteColour; water: Water }): StyleSpecification {
  const base = basemapStyle();
  const lineZoom = explore ? { minzoom: LINE_MIN_ZOOM, filter: inSlugs(explore.trails) } : {};
  const exploreLayers: LayerSpecification[] = explore
    ? [
        { id: "trail-hl", type: "line", source: "trails", filter: isSlug(explore.hl), layout: { "line-cap": "round", "line-join": "round" }, paint: { "line-color": cssVar("--focus"), "line-width": ["interpolate", ["linear"], ["zoom"], 9, 4, 15, 8] } },
        { id: "clusters", type: "circle", source: "starts", filter: ["has", "point_count"], paint: { "circle-color": cssVar("--accent"), "circle-stroke-width": 3, "circle-stroke-color": cssVar("--map-route-casing"), "circle-radius": ["step", ["get", "point_count"], 16, 10, 20, 50, 26] } },
        { id: "cluster-count", type: "symbol", source: "starts", filter: ["has", "point_count"], layout: { "text-field": ["get", "point_count_abbreviated"], "text-font": ["Noto Sans Medium"], "text-size": 13, "text-allow-overlap": true }, paint: { "text-color": cssVar("--accent-contrast") } },
        { id: "start-pin", type: "circle", source: "starts", maxzoom: PIN_MAX_ZOOM, filter: ["all", ["!", ["has", "point_count"]], ["!", ["get", "closed"]]], paint: { "circle-radius": 7, "circle-color": cssVar("--route"), "circle-stroke-width": 3, "circle-stroke-color": cssVar("--map-route-casing") } },
        // Closed (NSW NPWS): the danger ring with a cross. The list's "Closed" badges are its text version.
        { id: "start-closed", type: "circle", source: "starts", maxzoom: PIN_MAX_ZOOM, filter: CLOSED_PIN, paint: { "circle-radius": 9, "circle-color": cssVar("--surface"), "circle-stroke-width": 3.5, "circle-stroke-color": cssVar("--danger") } },
        { id: "start-closed-cross", type: "symbol", source: "starts", maxzoom: PIN_MAX_ZOOM, filter: CLOSED_PIN, layout: { "icon-image": CLOSED_CROSS, "icon-allow-overlap": true, "icon-size": 0.75 }, paint: { "icon-color": cssVar("--danger") } },
        { id: "start-hl", type: "circle", source: "hl", paint: { "circle-radius": 10, "circle-color": cssVar("--focus"), "circle-stroke-width": 4, "circle-stroke-color": cssVar("--map-route-casing") } },
      ]
    : [];
  return {
    version: 8,
    glyphs: base.glyphs,
    sprite: base.sprite,
    sources: {
      ...base.sources,
      trails: { type: "geojson", data },
      scrub: { type: "geojson", data: scrub },
      ...(explore && {
        starts: { type: "geojson", data: startsFC(explore.trails), cluster: true, clusterMaxZoom: CLUSTER_MAX_ZOOM, clusterRadius: 50 },
        hl: { type: "geojson", data: pointFC(explore.trails.find((x) => x.slug === explore.hl)?.start) },
      }),
      ...(one && oneSources(one.trail, one.water)),
    },
    layers: [
      ...base.below,
      ...base.labels,
      { id: "trail-casing", type: "line", source: "trails", ...lineZoom, layout: { "line-cap": "round", "line-join": "round" }, paint: { "line-color": cssVar("--map-route-casing"), "line-width": ["interpolate", ["linear"], ["zoom"], 9, 4, 15, 9] } },
      { id: "trail-line", type: "line", source: "trails", ...lineZoom, layout: { "line-cap": "round", "line-join": "round" }, paint: { "line-color": cssVar("--route"), "line-width": ["interpolate", ["linear"], ["zoom"], 9, 2, 15, 5] } },
      ...exploreLayers,
      ...(one ? oneLayers(one.colour) : []),
      { id: "scrub-dot", type: "circle", source: "scrub", paint: { "circle-radius": 8, "circle-color": cssVar("--focus"), "circle-stroke-width": 4, "circle-stroke-color": cssVar("--map-route-casing") } },
    ],
  };
}

/** `onCannot`: this browser can't draw a map (no WebGL). */
type Props = { onCannot?: () => void } & (
  | { mode: "all"; label: string; trails: readonly MapTrail[]; focus: BBox; onArea: (bbox: BBox) => void; closedKey: [label: string, item: string] }
  | ({ mode: "one"; label: string; lines: [number, number][][]; bbox: [number, number, number, number]; lengthM: number; labels: MapColourLabels; tourLabels: TourLabels } & OneTrail)
);

/** MapLibre map of all trails (Explore) or one trail (trail page). Client-only, loaded lazily. */
export default function TrailMap(props: Props) {
  const el = useRef<HTMLElement>(null);
  const mapRef = useRef<maplibregl.Map>(null);
  const router = useRouter();
  const [ready, setReady] = useState(false);
  const [offline, setOffline] = useState(false);
  const [buildOffline, setBuildOffline] = useState(false); // build the map though there may be no connection
  const [online, setOnline] = useState(true); // the connection now; `offline` means the map couldn't load
  const onlineNow = useRef(true); // the same, for checks after an await
  const [areaButton, setAreaButton] = useState(false);
  // Trail page: how the route is coloured. Not stored; every visit starts plain.
  const [colour, setColour] = useState<RouteColour>("plain");
  const colourNow = useRef(colour);
  colourNow.current = colour;
  const download = useHeld(props.mode === "one" ? props.slug : "");
  // Trail page: what hikers last reported at each water point, from the page's copy until the Conditions list shares
  // a fresh one. Expiry is checked here, in the browser, so a cached page never shows a report past its time.
  const [conditions, setConditions] = useState<ApiCondition[]>(() => (props.mode === "one" ? (sharedConditions(props.slug) ?? props.conditions) : []));
  const [now, setNow] = useState(Date.now);
  const water = useMemo(() => waterStatus(conditions, now), [conditions, now]);
  const waterNow = useRef(water);
  waterNow.current = water;
  // Latest Explore props, read by map callbacks and the theme rebuild without re-creating the map.
  const explore = useRef<ExploreState>({ trails: props.mode === "all" ? props.trails : [], hl: null });
  const latest = useRef(props);
  const fittedTo = useRef(""); // the focus box the map last fitted to
  latest.current = props;
  // Trail page: the 3D flyover, its code loaded on the first tap (components/trail/flyover.ts).
  const [fly, setFly] = useState<FlyState | null>(null);
  const flight = useRef<Flight>(null);
  const flyButton = useRef<HTMLButtonElement>(null);
  const flyBar = useRef<HTMLDivElement>(null);
  // Trail page: the photo tour (same lazy code). `tour` holds it while open; `tourAt` is the photo shown.
  const [tourAt, setTourAt] = useState<number | null>(null);
  const tour = useRef<{ code: FlyoverCode; still: boolean }>(null);
  const tourButton = useRef<HTMLButtonElement>(null);
  const tourCard = useRef<HTMLElement>(null);
  /** Where focus goes when a mode ends: its button after Stop, Close or Escape; the map after going offline. */
  const refocus = useRef<"fly" | "tour" | "map" | null>(null);
  /** False from a theme change until the new style has loaded (setTerrain throws on a loading style). */
  const styleLoaded = useRef(false);
  const endFly = (focus = false) => {
    flight.current?.stop();
    flight.current = null;
    if (focus) refocus.current = "fly";
    setFly(null);
  };
  const endTour = (focus = false) => {
    const map = mapRef.current;
    const p = latest.current;
    if (tour.current && map && p.mode === "one") tour.current.code.restore(map, p.bbox, ONE_PADDING, tour.current.still);
    tour.current = null;
    if (focus) refocus.current = "tour";
    setTourAt(null);
  };

  // Re-create the map when the connection comes back (if it couldn't load). Offline, the flyover stops and its button
  // hides: terrain and the flyover code need the network.
  // biome-ignore lint/correctness/useExhaustiveDependencies: endFly only touches refs and a state setter
  useEffect(() => {
    setOnline(navigator.onLine);
    onlineNow.current = navigator.onLine;
    const back = () => { setOffline(false); setOnline(true); onlineNow.current = true; };
    const gone = () => {
      // The buttons unmount: if focus was in the bar or card, put it on the map rather than lose it to the page.
      const focused = document.activeElement;
      const inMode = [flyBar.current, tourCard.current].some((n) => n?.contains(focused));
      setOnline(false);
      onlineNow.current = false;
      endFly();
      endTour();
      if (inMode) refocus.current = "map";
    };
    window.addEventListener("online", back);
    window.addEventListener("offline", gone);
    return () => {
      window.removeEventListener("online", back);
      window.removeEventListener("offline", gone);
    };
  }, []);

  // biome-ignore lint/correctness/useExhaustiveDependencies: create the map once per mount (and again after reconnecting)
  useEffect(() => {
    const node = el.current;
    if (!node) return;
    ensureProtocol();
    const [west, south, east, north] = props.mode === "one" ? props.bbox : props.focus;
    const middle: Position = [(west + east) / 2, (south + north) / 2];
    // With no connection, build the map only if the phone has tiles there.
    if (!navigator.onLine && (offline || !buildOffline)) {
      let left = false;
      // Say so meanwhile (a late yes takes it back), unless signal has returned: then build the map.
      const slow = setTimeout(() => (navigator.onLine ? setBuildOffline(true) : setOffline(true)), WAIT_MS);
      void storedAt(middle).then((yes) => {
        if (left) return;
        clearTimeout(slow);
        const build = yes || navigator.onLine; // signal may be back by now
        if (build) setBuildOffline(true);
        setOffline(!build);
      });
      return () => { left = true; clearTimeout(slow); };
    }
    const all = props.mode === "all";
    const data: string | FeatureCollection = all
      ? "/trails.geojson"
      : { type: "FeatureCollection", features: [{ type: "Feature", properties: {}, geometry: { type: "MultiLineString", coordinates: props.lines } }] };
    const one = () => (props.mode === "one" ? { trail: props, colour: colourNow.current, water: waterNow.current } : undefined);
    const map = createMap({
      container: node,
      style: buildStyle(data, EMPTY, all ? explore.current : undefined, one()),
      bounds: props.mode === "one" ? props.bbox : props.focus,
      fitBoundsOptions: { padding: all ? 40 : ONE_PADDING },
      maxBounds: REGION_LIMIT,
      minZoom: 8,
      maxZoom: 17,
      attributionControl: { compact: true },
      cooperativeGestures: !all,
    });
    if (!map) return latest.current.onCannot?.();
    mapRef.current = map;
    const listeners = new AbortController(); // DOM listeners added below, removed with the map
    if (props.mode === "all") fittedTo.current = props.focus.join();
    map.addControl(new maplibregl.NavigationControl({ showCompass: false }), "top-right");
    // The box can still be settling when the map starts (fonts, lazy load); keep the canvas matched to it.
    const resize = new ResizeObserver(() => map.resize());
    resize.observe(node);
    // Our icons aren't in the sprite: add them whenever a style (first load, theme swap) asks for one.
    map.on("styleimagemissing", (e) => addStrokeIcon(map, e.id));
    const markCenter = () => {
      const c = map.getCenter();
      node.dataset.center = `${c.lng.toFixed(4)},${c.lat.toFixed(4)}`;
    };
    markCenter();
    if (!all) {
      // A mode chosen while the style was still loading.
      map.on("style.load", () => {
        styleLoaded.current = true;
        showColour(map, colourNow.current);
      });
      map.on("moveend", markCenter);
    }
    const markReady = () => {
      // The list may have changed while the style loaded (also after reconnecting): draw what it shows now.
      if (all) explore.current = showTrails(map, node, explore.current);
      // So may the water reports.
      const p = latest.current;
      if (p.mode === "one") map.getSource<maplibregl.GeoJSONSource>("pois")?.setData(poisFC(p.pois, waterNow.current));
      setReady(true);
    };
    map.on("load", markReady); // once every tile in view has arrived or failed
    // With tiles on the phone here, don't wait for the others: on weak signal one may never do either.
    map.once("style.load", () => void storedAt(middle).then((yes) => { if (yes && mapRef.current === map) markReady(); }));
    const stopRetrying = retryWhenBack(map, () => { if (all) map.getSource<maplibregl.GeoJSONSource>("trails")?.setData(data); });
    map.on("error", (e) => {
      if (!navigator.onLine && !map.loaded()) void storedAt(middle).then((yes) => { if (!yes && !navigator.onLine && mapRef.current === map) setOffline(true); });
      console.error("map", e.error);
      // MapLibre counts a failed source as done but draws no new frame, and "load" is only checked while drawing:
      // a failure that lands after the map went idle (tile server down, slow device) would leave it loading forever.
      // An update of the sources, not just a repaint, also asks for the next wider tile, which may be stored (see record-map).
      map.setMaxZoom(map.getMaxZoom());
    });

    if (!all) {
      // A water point with a hiker's report opens that report in Conditions, where it's in words: from the point or its badge.
      const reportAt = (e: maplibregl.MapLayerMouseEvent) => e.features?.find((f) => f.properties?.report)?.properties?.report;
      for (const layer of ["trail-pois", "trail-water-badge"]) {
        map.on("click", layer, (e) => {
          const report = reportAt(e);
          if (typeof report !== "string") return;
          location.hash = `report-${report}`;
          document.getElementById(`report-${report}`)?.scrollIntoView(); // also when the hash is already this one
        });
        map.on("mousemove", layer, (e) => { map.getCanvas().style.cursor = reportAt(e) ? "pointer" : ""; });
        map.on("mouseleave", layer, () => { map.getCanvas().style.cursor = ""; });
      }
    }
    if (all) {
      node.dataset.trailCount = String(explore.current.trails.length);
      node.dataset.closedCount = closedCount(explore.current.trails);
      const open = (e: maplibregl.MapLayerMouseEvent) => {
        const slug = e.features?.[0]?.properties?.slug;
        if (typeof slug === "string") router.push(`/trails/${slug}`);
      };
      map.on("click", "trail-line", open);
      map.on("click", "start-pin", open);
      map.on("click", "start-closed", open);
      map.on("click", "clusters", async (e) => {
        const f = e.features?.[0];
        const id = f?.properties?.cluster_id;
        if (!f || typeof id !== "number" || f.geometry.type !== "Point") return;
        const zoom = await map.getSource<maplibregl.GeoJSONSource>("starts")?.getClusterExpansionZoom(id);
        map.easeTo({ center: f.geometry.coordinates as [number, number], zoom });
      });
      for (const layer of ["trail-line", "start-pin", "start-closed", "clusters"]) {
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
      map.on("moveend", () => {
        markCenter();
        if (byPerson) setAreaButton(true);
        byPerson = false;
      });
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
    // The Conditions list shares each fresh copy of the reports; only this trail's copy counts.
    const slug = props.mode === "one" ? props.slug : undefined;
    const takeConditions = (reports: ApiCondition[] | undefined) => {
      if (!reports) return;
      setConditions(reports);
      setNow(Date.now());
    };
    const onConditions = (e: Event) => {
      const shared = (e as CustomEvent<SharedConditions>).detail;
      if (shared.slug === slug) takeConditions(shared.reports);
    };
    window.addEventListener(SCRUB_EVENT, onScrub);
    if (all) window.addEventListener(HIGHLIGHT_EVENT, onHighlight);
    else {
      window.addEventListener(CONDITIONS_EVENT, onConditions);
      // A copy shared between the first render and this subscription would otherwise be missed.
      if (slug) takeConditions(sharedConditions(slug));
    }
    const onTheme = () => {
      endFly(); // the new style has no terrain; stop cleanly first
      endTour();
      styleLoaded.current = false;
      map.setStyle(buildStyle(data, pointFC(scrubAt), all ? explore.current : undefined, one()));
    };
    window.addEventListener("themechange", onTheme);
    return () => {
      endFly();
      endTour();
      window.removeEventListener("themechange", onTheme);
      window.removeEventListener(SCRUB_EVENT, onScrub);
      window.removeEventListener(HIGHLIGHT_EVENT, onHighlight);
      window.removeEventListener(CONDITIONS_EVENT, onConditions);
      resize.disconnect();
      listeners.abort();
      stopRetrying();
      map.remove();
      mapRef.current = null;
      // A re-created map (after reconnecting) must load its own style before the modes show or touch terrain.
      styleLoaded.current = false;
      setReady(false);
    };
  }, [offline, buildOffline]);

  // Trail page: mark water points with what hikers reported.
  useEffect(() => {
    const p = latest.current;
    if (p.mode !== "one") return;
    mapRef.current?.getSource<maplibregl.GeoJSONSource>("pois")?.setData(poisFC(p.pois, water));
  }, [water]);
  // And drop a mark when its report expires, even if the page stays open, or the phone has slept (timers stop then).
  useEffect(() => {
    const look = () => setNow(Date.now());
    document.addEventListener("visibilitychange", look);
    return () => document.removeEventListener("visibilitychange", look);
  }, []);
  useEffect(() => {
    const next = Math.min(...conditions.map((r) => (r.kind === "water" && r.expiresAt ? Date.parse(r.expiresAt) : Infinity)).filter((t) => t > now));
    if (!Number.isFinite(next)) return;
    const timer = setTimeout(() => setNow(Date.now()), Math.min(next - now + 1000, 2 ** 31 - 1));
    return () => clearTimeout(timer);
  }, [conditions, now]);

  // Trail page: colour the route by the chosen mode.
  useEffect(() => {
    if (mapRef.current) showColour(mapRef.current, colour);
  }, [colour]);

  // Flyover and photo tour: Escape ends either. Focus goes into the bar or card when one starts, and back to the
  // button that started it after Stop, Close or Escape.
  const active = fly ? "fly" : tourAt !== null ? "tour" : null;
  // biome-ignore lint/correctness/useExhaustiveDependencies: endFly and endTour only touch refs, the map and state setters
  useEffect(() => {
    if (!active) {
      if (refocus.current) ({ fly: flyButton, tour: tourButton, map: el }[refocus.current]).current?.focus();
      refocus.current = null;
      return;
    }
    (active === "fly" ? flyBar : tourCard).current?.querySelector<HTMLButtonElement>('button:not([aria-disabled="true"])')?.focus();
    // Only for Escape meant for the map: not one a dialog or menu has handled, nor one pressed elsewhere on the page.
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented) return;
      const focused = document.activeElement;
      if (focused !== document.body && ![el.current, flyBar.current, tourCard.current].some((n) => n?.contains(focused))) return;
      (active === "fly" ? endFly : endTour)(true);
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [active]);

  // Photo tour: move to the photo shown and light up its pin (none when the tour is closed).
  useEffect(() => {
    const map = mapRef.current;
    const p = latest.current;
    if (!map || p.mode !== "one") return;
    if (map.getLayer("trail-photo-hl")) map.setFilter("trail-photo-hl", photoAt(tourAt));
    const photo = tourAt === null ? undefined : p.photos[tourAt];
    if (photo && tour.current) tour.current.code.showPhoto(map, photo.at, tour.current.still);
  }, [tourAt]);

  const startFly = async () => {
    const map = mapRef.current;
    if (!map || props.mode !== "one") return;
    const still = matchMedia("(prefers-reduced-motion: reduce)").matches; // read now, as the person taps
    const code = await loadFlyover("flyover");
    // A theme change or going offline can land mid-import.
    if (!code || flight.current || mapRef.current !== map || !styleLoaded.current || !onlineNow.current) return;
    endTour(); // one mode at a time
    flight.current = code.startFlyover(map, { lines: props.lines, bbox: props.bbox, lengthM: props.lengthM, still, padding: ONE_PADDING, onState: setFly });
  };

  const startTour = async () => {
    const map = mapRef.current;
    if (!map || props.mode !== "one") return;
    const still = matchMedia("(prefers-reduced-motion: reduce)").matches; // read now, as the person taps
    const code = await loadFlyover("photo tour");
    if (!code || tour.current || mapRef.current !== map || !styleLoaded.current || !onlineNow.current) return;
    endFly(); // one mode at a time
    tour.current = { code, still };
    setTourAt(0);
  };

  /** "Route in words" in the flyover bar pauses it, opens the text version under the map and moves focus to it. */
  const toWords = (e: MouseEvent) => {
    flight.current?.pause();
    const words = document.getElementById("route-words");
    if (!(words instanceof HTMLDetailsElement)) return;
    e.preventDefault();
    words.open = true;
    words.querySelector("summary")?.focus();
  };

  const canFly = props.mode === "one" && props.lines.some((l) => l.length >= 2);
  const canTour = props.mode === "one" && props.photos.length >= 2;
  const shown = props.mode === "one" && tourAt !== null ? props.photos[tourAt] : undefined;
  // Read out by the status line: the flyover's state, or the photo the tour shows.
  let status = "";
  if (props.mode === "one" && fly) status = props.tourLabels[fly.mode];
  else if (props.mode === "one" && shown && tourAt !== null) status = fill(props.tourLabels.photoStatus, { n: tourAt + 1, total: props.photos.length, title: shown.alt });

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
      <section
        ref={el}
        className="map-canvas"
        aria-label={props.label}
        tabIndex={-1}
        {...(props.mode === "one" && { "data-colour": colour, "data-poi-count": props.pois.length, "data-water": [...water].map(([osm, w]) => `${osm}:${w.status}:${w.reportId}`).join(), "data-arrows": "on", "data-tour": fly?.mode ?? (tourAt === null ? "off" : "tour") })}
      />
      {props.mode === "one" && !offline && !active && <ColourSwitch labels={props.labels} colour={colour} onChange={setColour} water={water} />}
      {props.mode === "one" && ready && !offline && online && !active && (canFly || canTour) && (
        <div className="map-modes">
          {canFly && <button ref={flyButton} type="button" className="btn" onClick={startFly}>{props.tourLabels.flyover}</button>}
          {canTour && <button ref={tourButton} type="button" className="btn" onClick={startTour}>{props.tourLabels.photoTour}</button>}
        </div>
      )}
      {props.mode === "one" && fly && (
        // biome-ignore lint/a11y/useSemanticElements: controls and a link, not a form; a fieldset would need a visible legend
        <div ref={flyBar} className="fly-bar" role="group" aria-label={props.tourLabels.flyover}>
          {fly.mode !== "still" && (
            <button type="button" className="btn" onClick={() => (fly.mode === "playing" ? flight.current?.pause() : flight.current?.play())}>
              <svg className="icon-s" aria-hidden="true"><use href={`/icons.svg#i-${fly.mode === "playing" ? "pause" : "play"}`} /></svg>
              {fly.mode === "playing" ? props.tourLabels.pause : props.tourLabels.play}
            </button>
          )}
          <button type="button" className="btn" onClick={() => endFly(true)}><svg className="icon-s" aria-hidden="true"><use href="/icons.svg#i-stop" /></svg>{props.tourLabels.stop}</button>
          {fly.mode !== "still" && (
            <span className="readout">{fill(props.tourLabels.progress, { done: formatDistance(fly.distM), total: formatDistance(props.lengthM) })}</span>
          )}
          {/* biome-ignore lint/a11y/useValidAnchor: a real in-page link (works without JS); the handler also opens the details */}
          <a className="words" href="#route-words" onClick={toWords}>{props.tourLabels.routeInWords}</a>
          {fly.mode === "still" && <p className="note">{props.tourLabels.still}</p>}
        </div>
      )}
      {props.mode === "one" && shown && tourAt !== null && (
        <PhotoCard ref={tourCard} photo={shown} at={tourAt} total={props.photos.length} labels={props.tourLabels} onStep={setTourAt} onClose={() => endTour(true)} />
      )}
      {props.mode === "one" && (
        <p role="status" className="visually-hidden">{status}</p>
      )}
      {props.mode === "all" && !offline && props.trails.some((x) => x.closed) && (
        <ul className="map-legend-ex" aria-label={props.closedKey[0]}>
          <li>
            <svg width="22" height="22" viewBox="0 0 44 44" aria-hidden="true"><circle className="pin-closed-ring" cx="22" cy="22" r="18" /><path className="pin-closed-cross" d="M14 14l16 16M30 14L14 30" /></svg>
            {props.closedKey[1]}
          </li>
        </ul>
      )}
      {areaButton && (
        <div className="map-top">
          <button type="button" className="btn" onClick={searchArea}>{t("map.searchArea")}</button>
        </div>
      )}
      {!ready && <p className="map-status" aria-hidden={!offline}>{!offline ? t("map.loading") : props.mode === "one" && !download && canDownload() ? t("map.offline") : ot("map.offlineShort")}</p>}
    </>
  );
}

/** The flyover and photo tour code, loaded on the first tap. Null offline, or with an old chunk after a deploy: the button stays, to try again. */
async function loadFlyover(what: string): Promise<FlyoverCode | null> {
  try {
    return await import("./trail/flyover");
  } catch (error) {
    console.error(what, error);
    return null;
  }
}

/** Fills `{name}` placeholders in a label from the page's catalogue. */
const fill = (label: string, values: Record<string, string | number>) => label.replace(/\{(\w+)\}/g, (m, k: string) => String(values[k] ?? m));

/**
 * The photo tour's card, beside the canvas: the photo with its title and credit (the tour's text version), and the
 * steps. Previous and Next stay focusable at the ends (aria-disabled), like the photo carousel, so focus isn't lost.
 */
function PhotoCard({ ref, photo, at, total, labels, onStep, onClose }: {
  ref: Ref<HTMLElement>; photo: Photo; at: number; total: number; labels: TourLabels; onStep: (i: number) => void; onClose: () => void;
}) {
  const step = (by: number) => { const i = at + by; if (i >= 0 && i < total) onStep(i); };
  return (
    <section ref={ref} className="tour-card" aria-label={labels.photoTour}>
      {/* alt="": the heading beside it carries the title, so it isn't read twice */}
      {/* biome-ignore lint/performance/noImgElement: photos are pre-sized on our CDN, as in the photo carousel */}
      <img src={photo.src} alt="" width={1000} height={667} loading="eager" decoding="async" />
      <div>
        <h3>{photo.alt}</h3>
        <p className="meta"><PhotoCredit photo={photo} /></p>
      </div>
      <div className="tour-nav">
        <span className="count">{fill(labels.photo, { n: at + 1, total })}</span>
        <button type="button" className="btn" aria-label={labels.previous} aria-disabled={at === 0} onClick={() => step(-1)}>{labels.previousShort}</button>
        <button type="button" className="btn" aria-label={labels.next} aria-disabled={at === total - 1} onClick={() => step(1)}>{labels.nextShort}</button>
        <button type="button" className="btn" aria-label={labels.close} onClick={onClose}>{labels.closeShort}</button>
      </div>
    </section>
  );
}

/** Plain, Steepness or Surface, over the map's top-left corner, with a text legend for the coloured modes. */
function ColourSwitch({ labels, colour, onChange, water }: { labels: MapColourLabels; colour: RouteColour; onChange: (c: RouteColour) => void; water: Water }) {
  // Each line links to a report of its kind, so the jump the map's tap gives is there for keyboards too.
  const reported = new Map([...water.values()].map((w) => [w.status, w.reportId]));
  const legend = colour === "steepness" ? Object.entries(STEEPNESS_COLOUR).map(([k, v]) => [labels.steepness[k as Steepness], v])
    : colour === "surface" ? Object.entries(SURFACE_COLOUR).map(([k, v]) => [labels.surface[k as SurfaceKind], v])
    : [];
  return (
    <div className="map-colour">
      <div className="segmented" role="radiogroup" aria-label={labels.group}>
        {COLOURS.map((c) => (
          <label key={c}>
            <input type="radio" name="route-colour" value={c} checked={colour === c} onChange={() => onChange(c)} />
            {labels.modes[c]}
          </label>
        ))}
      </div>
      {legend.length > 0 && (
        <ul className="legend map-legend">
          {legend.map(([label, token]) => <li key={label}><i style={{ background: `var(${token})` }} />{label}</li>)}
        </ul>
      )}
      {reported.size > 0 && (
        <ul className="legend map-legend" aria-label={labels.water.key}>
          {(["dry", "water"] as const).map((k) => {
            const id = reported.get(k);
            return id && <li key={k}><a href={`#report-${id}`}><WaterKey status={k} />{k === "dry" ? labels.water.dry : labels.water.water}</a></li>;
          })}
        </ul>
      )}
    </div>
  );
}

/** A water point with a hiker's report, as drawn on the map (docs/mockups/trail.html). */
function WaterKey({ status }: { status: WaterStatus["status"] }) {
  const dry = status === "dry";
  return (
    <svg width="16" height="16" viewBox="0 0 44 44" aria-hidden="true">
      <circle cx="22" cy="22" r="16" fill="var(--surface)" stroke={dry ? "var(--danger)" : "var(--text-muted)"} strokeWidth={dry ? 4 : 2} />
      <circle cx="32" cy="12" r="10" fill={dry ? "var(--danger)" : "var(--ok)"} stroke="var(--surface)" strokeWidth="2" />
      <path d={dry ? "M28 8l8 8M36 8l-8 8" : "M27.5 12.5l3 3 6-6"} fill="none" stroke="var(--surface)" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}
