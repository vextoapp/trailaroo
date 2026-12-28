"use client";
import { ACTIVE_REGION, bbox, type Position } from "@trailaroo/core/client";
import type { FollowTrail } from "@trailaroo/core/navigation";
import { ot } from "@trailaroo/core/offline-i18n";
import { rt } from "@trailaroo/core/record-i18n";
import type { Fix, Gap, Point, Span } from "@trailaroo/core/recording";
import type { FeatureCollection } from "geojson";
import maplibregl, { type FilterSpecification, type StyleSpecification } from "maplibre-gl";
import "maplibre-gl/dist/maplibre-gl.css";
import { useEffect, useRef, useState } from "react";
import { canDownload } from "@/lib/downloads/index-store";
import { gapLines, trackLines } from "@/lib/recorder/track-lines";
import { useHeld } from "../downloads/use-held";
import { basemapStyle, cssVar, ensureProtocol, REGION_LIMIT, retryWhenBack, storedAt } from "../map/basemap";

const EMPTY: FeatureCollection = { type: "FeatureCollection", features: [] };
const lineFC = (lines: Position[][]): FeatureCollection =>
  lines.length ? { type: "FeatureCollection", features: [{ type: "Feature", properties: {}, geometry: { type: "MultiLineString", coordinates: lines } }] } : EMPTY;
const pointFC = (p?: Position): FeatureCollection =>
  p ? { type: "FeatureCollection", features: [{ type: "Feature", properties: {}, geometry: { type: "Point", coordinates: p } }] } : EMPTY;
/** A circle of `radiusM` metres, as a polygon (GPS accuracy). */
function circleFC(p: Position | undefined, radiusM: number): FeatureCollection {
  if (!p) return EMPTY;
  const ring: Position[] = [];
  for (let i = 0; i <= 48; i++) {
    const a = (i / 48) * 2 * Math.PI;
    ring.push([p[0] + (Math.cos(a) * radiusM) / (111_320 * Math.cos((p[1] * Math.PI) / 180)), p[1] + (Math.sin(a) * radiusM) / 110_540]);
  }
  return { type: "FeatureCollection", features: [{ type: "Feature", properties: {}, geometry: { type: "Polygon", coordinates: [ring] } }] };
}

/** Where the blue dot is drawn: the standard "you are here" blue, readable on every basemap theme. */
const ME = "#2F80ED";
/** Seconds the track layer may lag a new fix by: a 12-hour recording is a long line to re-tile. */
const TRACK_EVERY_MS = 2000;
const FOLLOW_ZOOM = 15;
/** Following the dot, a move shorter than this (in CSS pixels) jumps instead of easing. */
const SMALL_STEP_PX = 40;
const lonLat = (p?: Point): Position | undefined => (p ? [p.lon, p.lat] : undefined);

/** `fit` frames the whole track when the map opens (a finished hike); `label` names the map for screen readers. */
type Props = { trail?: FollowTrail; points: Point[]; pauses: Span[]; gaps: Gap[]; here?: Fix; followMe: boolean; onUserMove?: () => void; fit?: boolean; label?: string;
  /** Straight lines back (to the trail, the start or a picked point), and the picked point. */
  back?: Position[][]; point?: Position;
  /** Which way the phone points, in degrees from north. */
  heading?: number;
  /** Brings both ends into view each time a new one is given. */
  frame?: [Position, Position];
  /** While set, tapping the map (or Enter, for its centre) picks a point instead of doing nothing. */
  onPick?: (at: Position) => void;
};

/** Each source's data. A map source handed new data has its worker cut it up, and every tile in view drawn, again. */
const SOURCES = {
  track: (p: Props) => lineFC(trackLines(p.points, [...p.pauses, ...p.gaps])),
  gaps: (p: Props) => lineFC(gapLines(p.gaps, p.trail)),
  start: (p: Props) => pointFC(lonLat(p.points[0])),
  route: (p: Props) => lineFC(p.trail?.lines ?? []),
  /** All that moves with a fix, in one source (every source costs drawing, even an empty one). `is` says which layer each is for. */
  live: (p: Props): FeatureCollection => {
    const at: Position | undefined = p.here && [p.here.lon, p.here.lat];
    const parts = { here: pointFC(at), accuracy: circleFC(at, p.here?.accuracy ?? 0), back: lineFC(p.back ?? []), point: pointFC(p.point) };
    return { type: "FeatureCollection", features: Object.entries(parts).flatMap(([is, fc]) => fc.features.map((f) => ({ ...f, properties: { is } }))) };
  },
};
type SourceId = keyof typeof SOURCES;
const only = (is: "here" | "accuracy" | "back" | "point"): FilterSpecification => ["==", ["get", "is"], is];

function buildStyle(p: Props): StyleSpecification {
  const base = basemapStyle();
  return {
    version: 8,
    glyphs: base.glyphs,
    sprite: base.sprite,
    sources: { ...base.sources, ...Object.fromEntries(Object.entries(SOURCES).map(([id, data]) => [id, { type: "geojson" as const, data: data(p) }])) },
    layers: [
      ...base.below,
      // The trail being followed, faint underneath, so the recorded track reads on top of it.
      { id: "route-casing", type: "line", source: "route", layout: { "line-cap": "round", "line-join": "round" }, paint: { "line-color": cssVar("--map-route-casing"), "line-width": 9, "line-opacity": 0.6 } },
      { id: "route", type: "line", source: "route", layout: { "line-cap": "round", "line-join": "round" }, paint: { "line-color": cssVar("--route"), "line-width": 4, "line-opacity": 0.5 } },
      { id: "track-casing", type: "line", source: "track", layout: { "line-cap": "round", "line-join": "round" }, paint: { "line-color": cssVar("--map-route-casing"), "line-width": 9 } },
      { id: "track", type: "line", source: "track", layout: { "line-cap": "round", "line-join": "round" }, paint: { "line-color": cssVar("--fam-foot"), "line-width": 5 } },
      // Time that wasn't recorded: a dotted line between the two ends, never a solid one.
      { id: "gaps", type: "line", source: "gaps", layout: { "line-cap": "round" }, paint: { "line-color": cssVar("--warn"), "line-width": 4, "line-dasharray": [0.1, 2.2] } },
      { id: "start", type: "circle", source: "start", paint: { "circle-radius": 8, "circle-color": cssVar("--route"), "circle-stroke-width": 3, "circle-stroke-color": "#FFFFFF" } },
      { id: "back", type: "line", source: "live", filter: only("back"), layout: { "line-cap": "round" }, paint: { "line-color": ME, "line-width": 4 } },
      { id: "point", type: "circle", source: "live", filter: only("point"), paint: { "circle-radius": 7, "circle-color": ME, "circle-stroke-width": 3, "circle-stroke-color": "#FFFFFF" } },
      { id: "accuracy", type: "fill", source: "live", filter: only("accuracy"), paint: { "fill-color": ME, "fill-opacity": 0.18 } },
      { id: "here", type: "circle", source: "live", filter: only("here"), paint: { "circle-radius": 9, "circle-color": ME, "circle-stroke-width": 3, "circle-stroke-color": "#FFFFFF" } },
      // Labels last, so place names stay readable over the track.
      ...base.labels,
    ],
  };
}

/** The live map: the recorded track (dashed across gaps), the followed trail underneath, and where you are. Client-only, loaded lazily. */
export default function RecordMap(props: Props) {
  const el = useRef<HTMLElement>(null);
  const mapRef = useRef<maplibregl.Map>(null);
  const latest = useRef(props);
  latest.current = props;
  const [ready, setReady] = useState(false);
  const [offline, setOffline] = useState(false); // no signal, and no map to show here
  const pushedAt = useRef(0);
  const { points, pauses, gaps, trail, here, followMe, back, point, heading, frame, onPick } = props;
  const download = useHeld(trail?.slug ?? "");
  /** The trail being followed isn't on the phone and could be. Not said about a hike that's finished (`fit`). */
  const couldDownload = trail && !props.fit && !download && canDownload();

  // The map is created once per mount; later props go in through setData.
  useEffect(() => {
    const node = el.current;
    if (!node) return;
    ensureProtocol();
    const first = latest.current;
    const start = first.here ? ([first.here.lon, first.here.lat] as Position) : (lonLat(first.points.at(-1)) ?? first.trail?.start);
    const [w, s, e, n] = ACTIVE_REGION.bbox;
    const whole = first.fit && first.points.length > 1 ? bbox([first.points.map((p): Position => [p.lon, p.lat])]) : undefined;
    const map = new maplibregl.Map({
      container: node,
      style: buildStyle(first),
      center: start ?? [(w + e) / 2, (s + n) / 2],
      zoom: start ? FOLLOW_ZOOM : 9,
      ...(whole && { bounds: whole, fitBoundsOptions: { padding: 40, maxZoom: FOLLOW_ZOOM + 1 } }),
      maxBounds: REGION_LIMIT,
      minZoom: 8,
      maxZoom: 17,
      // No fading labels: MapLibre would redraw the whole map for 0.3 s after every fix, though the dot moves a pixel or so.
      fadeDuration: 0,
      attributionControl: { compact: true },
    });
    mapRef.current = map;
    map.addControl(new maplibregl.NavigationControl({ showCompass: false }), "top-right");
    const resize = new ResizeObserver(() => map.resize());
    resize.observe(node);
    // Ready as soon as the sources exist: where you are and the track never wait for tiles, which may not arrive.
    map.on("style.load", () => setReady(true));
    // Whether any of the basemap is on show, in part or from a wider zoom. Failed tiles have nothing in them.
    const drawn = () => ["earth", "water"].some((sourceLayer) => map.querySourceFeatures("basemap", { sourceLayer }).length > 0);
    let asking = false;
    // After each frame, not on "load" or "idle": those also come when every tile has failed, and never when one has no terrain.
    map.on("render", () => {
      if (navigator.onLine || drawn()) return setOffline(false);
      if (asking) return;
      asking = true;
      const c = map.getCenter();
      void storedAt([c.lng, c.lat]).then((yes) => {
        asking = false;
        if (mapRef.current === map) setOffline(!yes && !navigator.onLine && !drawn()); // a stored one is on its way
      });
    });
    const onSignal = () => map.triggerRepaint();
    window.addEventListener("online", onSignal);
    window.addEventListener("offline", onSignal);
    const stopRetrying = retryWhenBack(map);
    map.on("click", (ev) => latest.current.onPick?.([ev.lngLat.lng, ev.lngLat.lat]));
    const onKey = (ev: KeyboardEvent) => {
      if (ev.key !== "Enter" || ev.target !== map.getCanvas()) return;
      const c = map.getCenter();
      latest.current.onPick?.([c.lng, c.lat]);
    };
    node.addEventListener("keydown", onKey);
    // Dragging or zooming by hand ends "follow me": the screen's Centre on me button turns it back on.
    // Only events with an originalEvent came from the person (wheel, pinch, the zoom buttons); easeTo below has none.
    map.on("dragstart", (ev) => ev.originalEvent && latest.current.onUserMove?.());
    map.on("zoomstart", (ev) => ev.originalEvent && latest.current.onUserMove?.());
    map.on("error", (ev) => {
      console.error("map", ev.error);
      map.triggerRepaint();
    });
    const onTheme = () => map.setStyle(buildStyle(latest.current));
    window.addEventListener("themechange", onTheme);
    return () => {
      window.removeEventListener("themechange", onTheme);
      node.removeEventListener("keydown", onKey);
      resize.disconnect();
      window.removeEventListener("online", onSignal);
      window.removeEventListener("offline", onSignal);
      stopRetrying();
      map.remove();
      mapRef.current = null;
      setReady(false);
    };
  }, []);

  const push = (...ids: SourceId[]) => {
    for (const id of ids) mapRef.current?.getSource<maplibregl.GeoJSONSource>(id)?.setData(SOURCES[id](latest.current));
  };

  // The recorded track is the costly part: at most every 2 s.
  // biome-ignore lint/correctness/useExhaustiveDependencies: `push` only reads refs
  useEffect(() => {
    if (!ready) return;
    const go = () => {
      pushedAt.current = Date.now();
      push("track");
    };
    const wait = pushedAt.current + TRACK_EVERY_MS - Date.now();
    if (wait <= 0) return go();
    const timer = setTimeout(go, wait);
    return () => clearTimeout(timer);
  }, [points, pauses, gaps, ready]);

  // The rest, each only when it changes: with a fix a second, sending them all every time costs battery.
  const start = points[0];
  // biome-ignore lint/correctness/useExhaustiveDependencies: `push` only reads refs
  useEffect(() => void (ready && push("start")), [start, ready]);
  // A gap filled along the trail needs the trail, which can load after them.
  // biome-ignore lint/correctness/useExhaustiveDependencies: `push` only reads refs
  useEffect(() => void (ready && push("gaps")), [gaps, trail, ready]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: `push` only reads refs
  useEffect(() => void (ready && push("route")), [trail, ready]);
  // `back` changes only with a fix or a tap, but is a new list each time.
  // biome-ignore lint/correctness/useExhaustiveDependencies: `push` only reads refs
  useEffect(() => void (ready && push("live")), [here, back, point, ready]);

  // Which way the phone points: an arrow on the dot, turned with the map. A page element, so a theme change doesn't lose it.
  const arrow = useRef<maplibregl.Marker>(undefined);
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !ready || !here || heading === undefined) return;
    if (!arrow.current) {
      const node = document.createElement("div");
      node.className = "heading-arrow";
      arrow.current = new maplibregl.Marker({ element: node, rotationAlignment: "map" });
      arrow.current.setLngLat([here.lon, here.lat]).addTo(map);
      node.setAttribute("aria-hidden", "true"); // the rows say the direction in words
    }
    arrow.current.setLngLat([here.lon, here.lat]).setRotation(heading);
  }, [here, heading, ready]);

  useEffect(() => {
    const map = mapRef.current;
    if (map && ready && frame) map.fitBounds(bbox([frame]), { padding: 60, maxZoom: 17, duration: 0 });
  }, [frame, ready]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map || !ready || !followMe || !here) return;
    const center: Position = [here.lon, here.lat];
    // A fix a second moves the dot a pixel or so: step there in one frame. Animating every fix keeps the map
    // redrawing nonstop, which drains the battery (and stalls slow CPUs that draw WebGL in software).
    const step = map.project(center).dist(map.project(map.getCenter()));
    if (!map.isEasing() && map.getZoom() >= FOLLOW_ZOOM && step < SMALL_STEP_PX) map.jumpTo({ center });
    else map.easeTo({ center, zoom: Math.max(map.getZoom(), FOLLOW_ZOOM), duration: matchMedia("(prefers-reduced-motion: reduce)").matches ? 0 : 600 });
  }, [followMe, here, ready]);

  return (
    <>
      <section ref={el} className="map-canvas" aria-label={props.label ?? rt("record.map.label")} tabIndex={-1} data-picking={onPick ? "" : undefined} />
      {(offline || !ready) && <p className="map-status" role="status">{!offline ? rt("map.loading") : couldDownload ? rt("map.offline") : ot("map.offlineShort")}</p>}
    </>
  );
}
