// Whether a map has anything to show with no signal. Load only from lazy chunks, like stored-tiles.ts.
import type { Position } from "@trailaroo/core/client";
import type { Map as MapLibre } from "maplibre-gl";
import { coverTile, WAIT_MS } from "./stored-tiles";

/**
 * Tells `say` whether there's no signal and no map to show where `map` is looking. Looked at after each frame, not on
 * "load" or "idle": those also come when every tile has failed, and never when one has no terrain. The phone is asked
 * once per place, and again when signal comes or goes. `storedAt` is its answer; none within `WAIT_MS` counts as no.
 * Returns the function that stops it.
 */
export function watchForMap(map: MapLibre, storedAt: (at: Position) => Promise<boolean>, say: (none: boolean) => void): () => void {
  // Whether any of the basemap is on show, in part or from a wider zoom. Failed tiles have nothing in them.
  const drawn = () => ["earth", "water"].some((sourceLayer) => map.querySourceFeatures("basemap", { sourceLayer }).length > 0);
  let asked: string | undefined; // the place last asked about
  let stored: boolean | undefined; // its answer: yes means a map is on its way
  const look = () => {
    if (navigator.onLine || drawn()) return say(false);
    const { lng, lat } = map.getCenter();
    const place = String(coverTile([lng, lat]));
    if (place !== asked) {
      asked = place;
      stored = undefined;
      const late = new Promise<false>((done) => setTimeout(() => done(false), WAIT_MS));
      void Promise.race([storedAt([lng, lat]), late]).then((yes) => {
        if (asked !== place) return; // it has moved on, or stopped
        stored = yes;
        look();
      });
    } else if (stored !== undefined) say(!stored);
  };
  const again = () => {
    asked = undefined;
    map.triggerRepaint();
  };
  map.on("render", look);
  window.addEventListener("online", again);
  window.addEventListener("offline", again);
  return () => {
    asked = undefined;
    window.removeEventListener("online", again);
    window.removeEventListener("offline", again);
  };
}
