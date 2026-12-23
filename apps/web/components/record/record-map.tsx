"use client";
import { ACTIVE_REGION, bbox, type Position } from "@trailaroo/core/client";
import type { FollowTrail } from "@trailaroo/core/navigation";
import { rt } from "@trailaroo/core/record-i18n";
import type { Fix, Gap, Point, Span } from "@trailaroo/core/recording";
import type { FeatureCollection } from "geojson";
import maplibregl, { type StyleSpecification } from "maplibre-gl";
import "maplibre-gl/dist/maplibre-gl.css";
import { useEffect, useRef, useState } from "react";
import { gapLines, trackLines } from "@/lib/recorder/track-lines";
import { basemapStyle, cssVar, ensureProtocol, REGION_LIMIT } from "../map/basemap";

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

/** The recorded track: the costly part, rebuilt at most every 2 s. */
const trackSources = (p: Props) => ({
  track: lineFC(trackLines(p.points, [...p.pauses, ...p.gaps])),
  gaps: lineFC(gapLines(p.gaps, p.trail)),
  start: pointFC(p.points[0] && [p.points[0].lon, p.points[0].lat]),
});
/** The followed trail, the lines back and the blue dot: cheap, so they follow every fix. */
function hereSources(p: Props) {
  const at: Position | undefined = p.here ? [p.here.lon, p.here.lat] : undefined;
  return { route: lineFC(p.trail?.lines ?? []), here: pointFC(at), accuracy: circleFC(at, p.here?.accuracy ?? 0), back: lineFC(p.back ?? []), point: pointFC(p.point) };
}

function buildStyle(p: Props): StyleSpecification {
  const base = basemapStyle();
  const d = { ...trackSources(p), ...hereSources(p) };
  return {
    version: 8,
    glyphs: base.glyphs,
    sprite: base.sprite,
    sources: { ...base.sources, ...Object.fromEntries(Object.entries(d).map(([id, data]) => [id, { type: "geojson" as const, data }])) },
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
      { id: "back", type: "line", source: "back", layout: { "line-cap": "round" }, paint: { "line-color": ME, "line-width": 4 } },
      { id: "point", type: "circle", source: "point", paint: { "circle-radius": 7, "circle-color": ME, "circle-stroke-width": 3, "circle-stroke-color": "#FFFFFF" } },
      { id: "accuracy", type: "fill", source: "accuracy", paint: { "fill-color": ME, "fill-opacity": 0.18 } },
      { id: "here", type: "circle", source: "here", paint: { "circle-radius": 9, "circle-color": ME, "circle-stroke-width": 3, "circle-stroke-color": "#FFFFFF" } },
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
  const [offline, setOffline] = useState(false);
  const pushedAt = useRef(0);
  const { points, pauses, gaps, trail, here, followMe, back, point, heading, frame, onPick } = props;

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
      attributionControl: { compact: true },
    });
    mapRef.current = map;
    map.addControl(new maplibregl.NavigationControl({ showCompass: false }), "top-right");
    const resize = new ResizeObserver(() => map.resize());
    resize.observe(node);
    map.on("load", () => setReady(true));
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
      if (!navigator.onLine && !map.loaded()) setOffline(true);
      console.error("map", ev.error);
      map.triggerRepaint();
    });
    const onTheme = () => map.setStyle(buildStyle(latest.current));
    window.addEventListener("themechange", onTheme);
    return () => {
      window.removeEventListener("themechange", onTheme);
      node.removeEventListener("keydown", onKey);
      resize.disconnect();
      map.remove();
      mapRef.current = null;
      setReady(false);
    };
  }, []);

  const push = (id: string, data: FeatureCollection) => mapRef.current?.getSource<maplibregl.GeoJSONSource>(id)?.setData(data);

  // The track and gaps, at most every 2 s. A gap filled along the trail needs the trail, which can load after them.
  // biome-ignore lint/correctness/useExhaustiveDependencies: `trail` is read through `latest`, and `push` only reads a ref
  useEffect(() => {
    if (!ready) return;
    const go = () => {
      pushedAt.current = Date.now();
      const d = trackSources(latest.current);
      push("track", d.track);
      push("gaps", d.gaps);
      push("start", d.start);
    };
    const wait = pushedAt.current + TRACK_EVERY_MS - Date.now();
    if (wait <= 0) return go();
    const timer = setTimeout(go, wait);
    return () => clearTimeout(timer);
  }, [points, pauses, gaps, trail, ready]);

  // The followed trail, and the blue dot with its accuracy circle.
  // biome-ignore lint/correctness/useExhaustiveDependencies: `push` only reads a ref
  useEffect(() => {
    if (!ready) return;
    const d = hereSources(latest.current);
    push("route", d.route);
    push("here", d.here);
    push("accuracy", d.accuracy);
    push("back", d.back);
    push("point", d.point);
  }, [trail, here, back, point, ready]);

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
      {!ready && <p className="map-status" role="status">{rt(offline ? "map.offline" : "map.loading")}</p>}
    </>
  );
}
