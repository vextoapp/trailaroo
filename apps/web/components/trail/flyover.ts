import type { Position } from "@trailaroo/core/client";
import { cameraAt, FLYOVER, flyoverDurationS, flyoverPath } from "@trailaroo/core/flyover";
import type maplibregl from "maplibre-gl";

/** Loaded on the first tap of "3D flyover" or "Photo tour" (trail-map.tsx), so the camera loop and its maths stay out of first load. */
export type FlyState = { mode: "playing" | "paused" | "finished" | "still"; distM: number };
export type Flight = { play(): void; pause(): void; stop(): void };

type Options = {
  lines: Position[][];
  bbox: [number, number, number, number];
  lengthM: number;
  /** Reduced motion: a still, tilted view of the whole route instead of the moving camera. */
  still: boolean;
  /** The trail map's fit padding, used again when the flyover stops. */
  padding: maplibregl.PaddingOptions;
  onState: (s: FlyState) => void;
};

/** Back to the flat map after the flyover or the photo tour: terrain off, north up, the whole route in view. */
export function restore(map: maplibregl.Map, bbox: Options["bbox"], padding: maplibregl.PaddingOptions, still: boolean): void {
  map.setTerrain(null);
  map.setPadding({ top: 0, right: 0, bottom: 0, left: 0 }); // showPhoto's padding stays on the map until reset
  map.fitBounds(bbox, { padding, pitch: 0, bearing: 0, animate: !still });
}

/** From 480 px the bar or card covers the foot of the map (globals.css): the padding that keeps the view above it. Narrower, it sits below the map. */
function coveredBottom(map: maplibregl.Map, narrow: number): number {
  return matchMedia("(min-width: 480px)").matches ? Math.round(map.getContainer().clientHeight * 0.55) : narrow;
}

/**
 * Photo tour: terrain on, the camera over the photo at the tour's pitch and zoom (SPEC > Models in use: FLYOVER).
 * Reduced motion (`still`) jumps there instead of flying. The photo sits above the card.
 */
export function showPhoto(map: maplibregl.Map, at: Position, still: boolean): void {
  if (!map.getTerrain()) map.setTerrain({ source: "terrain", exaggeration: FLYOVER.exaggeration });
  const camera = { center: at, pitch: FLYOVER.tourPitch, zoom: FLYOVER.tourZoom, padding: { top: 0, right: 0, bottom: coveredBottom(map, 0), left: 0 } };
  if (still) map.jumpTo(camera);
  else map.flyTo(camera);
}

/** How often the distance readout updates while playing. */
const READOUT_MS = 250;
/** Keys that move MapLibre's map (its keyboard handler): these pause the flyover; Tab, Shift and the like don't. */
const MOVE_KEYS = new Set(["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "+", "-", "=", "PageUp", "PageDown", "Home", "End"]);

/**
 * Flies the camera along the route with terrain on (SPEC > Models in use: FLYOVER). Elapsed time only runs while
 * playing, so a pause (or the person moving the map) never loses the place. The camera stays where it ends.
 * Needs a route of at least 2 points (`flyoverPath` gives none for less), which the caller checks.
 */
export function startFlyover(map: maplibregl.Map, { lines, bbox, lengthM, still, padding, onState }: Options): Flight {
  const path = flyoverPath(lines);
  const durationMs = flyoverDurationS(lengthM) * 1000;
  let mode: FlyState["mode"] = still ? "still" : "paused";
  let elapsed = 0;
  let last = 0;
  let shown = 0;
  let raf = 0;
  // Readout runs on the trail's stated length so it ends exactly at the total shown
  const distNow = () => (elapsed / durationMs) * lengthM;
  const set = (m: FlyState["mode"]) => {
    mode = m;
    onState({ mode, distM: distNow() });
  };

  map.setTerrain({ source: "terrain", exaggeration: FLYOVER.exaggeration });

  const frame = (now: number) => {
    elapsed = Math.min(durationMs, elapsed + Math.max(0, now - last));
    last = now;
    const cam = cameraAt(path, elapsed / durationMs);
    map.jumpTo({ center: cam.at, bearing: cam.bearing, pitch: FLYOVER.pitch, zoom: FLYOVER.zoom });
    if (elapsed >= durationMs) {
      raf = 0;
      set("finished");
      return;
    }
    if (now - shown >= READOUT_MS) {
      shown = now;
      onState({ mode, distM: distNow() });
    }
    raf = requestAnimationFrame(frame);
  };

  const play = () => {
    if (mode === "playing" || mode === "still") return;
    if (mode === "finished") elapsed = 0; // Play after the end starts again
    last = shown = performance.now();
    set("playing");
    raf = requestAnimationFrame(frame);
  };
  const pause = () => {
    if (mode !== "playing") return;
    cancelAnimationFrame(raf);
    raf = 0;
    set("paused");
  };

  // The person wins: touching or pressing on the map, a wheel, a map-moving key, or the zoom buttons pause it, and so does hiding the
  // tab. Pointer down, not dragstart: jumpTo stops MapLibre's gesture handlers every frame, so a drag never starts.
  const listeners = new AbortController();
  const byPerson = (e: { originalEvent?: unknown }) => { if (e.originalEvent) pause(); };
  const events = ["dragstart", "zoomstart", "rotatestart", "pitchstart"] as const;
  for (const name of events) map.on(name, byPerson);
  const node = map.getCanvasContainer();
  node.addEventListener("pointerdown", pause, { signal: listeners.signal });
  node.addEventListener("wheel", pause, { passive: true, signal: listeners.signal });
  node.addEventListener("keydown", (e) => { if (MOVE_KEYS.has(e.key)) pause(); }, { signal: listeners.signal });
  document.addEventListener("visibilitychange", () => { if (document.hidden) pause(); }, { signal: listeners.signal });

  const stop = () => {
    cancelAnimationFrame(raf);
    raf = 0;
    listeners.abort();
    for (const name of events) map.off(name, byPerson);
    restore(map, bbox, padding, still);
  };

  if (still) {
    // Fit the route above the bar (with the still note). The colour switch is hidden, so the top needs no room for it.
    map.fitBounds(bbox, { padding: { top: 20, right: 20, bottom: coveredBottom(map, 20), left: 20 }, pitch: FLYOVER.pitch, bearing: 0, animate: false });
    set("still");
  } else {
    const first = path[0];
    if (first) map.jumpTo({ center: first.at, bearing: first.bearing, pitch: FLYOVER.pitch, zoom: FLYOVER.zoom });
    play();
  }
  return { play, pause, stop };
}
