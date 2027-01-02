import { ACTIVE_REGION, HOME_AREA, LOCATION_KEY, type Position, t } from "@trailaroo/core/client";
import type { Fix } from "@trailaroo/core/recording";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import * as z from "zod/mini";
import { coord, readStored, writeStored } from "./device-store";

export type BBox = [west: number, south: number, east: number, north: number];

/**
 * Where the device is. Every GPS read in the app goes through this interface (CLAUDE.md > Decisions),
 * so the native Capacitor source can replace the browser one in M8.
 */
export interface LocationSource {
  current(): Promise<Position>;
  /** Live fixes until the returned function is called. Raw (no rounding); the recorder filters them. */
  watch(onFix: (fix: Fix) => void, onError: (e: LocationError) => void): () => void;
}

export class LocationError extends Error {
  constructor(readonly reason: "denied" | "unavailable" | "timeout") {
    super(`location ${reason}`);
  }
}

/** About 100 m: enough to sort trails, and all that's kept. */
const round3 = (n: number) => Math.round(n * 1000) / 1000;

/** Browsers give null or NaN (heading when standing still) for what they don't know; a Fix only has null. */
const finiteOrNull = (n: number | null) => (n !== null && Number.isFinite(n) ? n : null);

function reasonOf(e: GeolocationPositionError): LocationError["reason"] {
  if (e.code === e.PERMISSION_DENIED) return "denied";
  if (e.code === e.TIMEOUT) return "timeout";
  return "unavailable";
}

const HANDOVERS = 10;
const SAME_HANDOVER_MS = 500;

export const browserLocation: LocationSource = {
  current: () =>
    new Promise((resolve, reject) => {
      if (!("geolocation" in navigator)) return reject(new LocationError("unavailable"));
      navigator.geolocation.getCurrentPosition(
        (p) => resolve([round3(p.coords.longitude), round3(p.coords.latitude)]),
        (e) => reject(new LocationError(reasonOf(e))),
        { enableHighAccuracy: false, timeout: 10_000, maximumAge: 60_000 },
      );
    }),
  watch(onFix, onError) {
    if (!("geolocation" in navigator)) {
      onError(new LocationError("unavailable"));
      return () => {};
    }
    // A busy phone hands fixes over late, in a bunch, so t is when each was taken, moved onto the phone's clock (pauses and
    // Finish go by that, and it can be minutes off GPS time): `behind` is the least any fix came after its own time, the
    // last few times some came. Not ever, as the clock can be put right during a hike; a bunch is one time.
    // A repeated or older one gets the last t again, so the recorder drops it and not those after it in the bunch. If it
    // goes on, the phone's times are no use, and t is when it came.
    let last = 0;
    let stuck = false;
    const handovers: { at: number; behind: number }[] = [];
    const timeOf = (taken: number) => {
      const now = Date.now();
      if (!Number.isFinite(taken)) {
        last = now;
        return last;
      }
      const h = handovers.at(-1);
      const inBunch = h !== undefined && Math.abs(now - h.at) < SAME_HANDOVER_MS;
      if (inBunch) h.behind = Math.min(h.behind, now - taken);
      else handovers.push({ at: now, behind: now - taken });
      if (handovers.length > HANDOVERS) handovers.shift();
      const t = taken + Math.min(...handovers.map((x) => x.behind));
      if (t > last) {
        stuck = false;
        last = t;
      } else if (!inBunch) {
        if (stuck) last = now;
        stuck = true;
      }
      return last;
    };
    const id = navigator.geolocation.watchPosition(
      (p) =>
        onFix({
          t: timeOf(p.timestamp),
          lon: p.coords.longitude,
          lat: p.coords.latitude,
          ele: finiteOrNull(p.coords.altitude),
          accuracy: p.coords.accuracy,
          speed: finiteOrNull(p.coords.speed),
          heading: finiteOrNull(p.coords.heading),
        }),
      (e) => {
        // GPS can be slow under trees: a timeout isn't a failure, the watch keeps waiting.
        if (e.code !== e.TIMEOUT) onError(new LocationError(reasonOf(e)));
      },
      { enableHighAccuracy: true, maximumAge: 0, timeout: 30_000 },
    );
    return () => navigator.geolocation.clearWatch(id);
  },
};

export const inRegion = ([lon, lat]: Position): boolean => {
  const [w, s, e, n] = ACTIVE_REGION.bbox;
  return lon >= w && lon <= e && lat >= s && lat <= n;
};

/** GPS for "Use my location" and "Near me": a fix in the region, or why there isn't one. */
export async function locate(source: LocationSource = browserLocation): Promise<{ at: Position } | { note: "denied" | "outside" | "unavailable" }> {
  try {
    const at = await source.current();
    return inRegion(at) ? { at } : { note: "outside" };
  } catch (e) {
    return { note: e instanceof LocationError && e.reason === "denied" ? "denied" : "unavailable" };
  }
}

/** A new fix when location is already allowed for this site; never prompts. */
async function refreshGps(): Promise<Position | undefined> {
  try {
    const permission = await navigator.permissions?.query({ name: "geolocation" });
    if (permission?.state !== "granted") return undefined;
    const found = await locate();
    return "at" in found ? found.at : undefined;
  } catch {
    return undefined;
  }
}

const position = z.tuple([coord(180), coord(90)]);
const chosenSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("home") }),
  z.object({ kind: z.literal("gps"), at: position }),
  z.object({
    kind: z.literal("place"),
    name: z.string().check(z.minLength(1)),
    at: position,
    bbox: z.optional(z.tuple([z.number(), z.number(), z.number(), z.number()])),
  }),
]);
export type Chosen = z.infer<typeof chosenSchema>;

const HOME: Chosen = { kind: "home" };
const HOME_AT: Position = [HOME_AREA.lon, HOME_AREA.lat];

/** Where "near" means for Explore: the home area until the person chooses otherwise; kept on the device. */
export function useChosenLocation() {
  const [chosen, setChosen] = useState<Chosen>(HOME);
  const revision = useRef(0); // bumped by every choice, so a slow GPS answer can't undo a later one
  const choose = useCallback((c: Chosen) => {
    revision.current++;
    setChosen(c);
    writeStored(LOCATION_KEY, c);
  }, []);
  /** For a choice that arrives later (a GPS fix): the returned function applies it only if nothing was chosen meanwhile. */
  const chooseLater = useCallback(() => {
    const at = revision.current;
    return (c: Chosen) => {
      if (revision.current !== at) return false;
      choose(c);
      return true;
    };
  }, [choose]);
  useEffect(() => {
    const stored = readStored(LOCATION_KEY, chosenSchema);
    if (!stored) return;
    if (stored.kind !== "gps") return setChosen(stored);
    // An old fix isn't "your location" any more: refresh it if the browser already allows it (no prompt),
    // otherwise start from the home area until the person asks again.
    let live = true;
    const commit = chooseLater();
    refreshGps().then((at) => live && at && commit({ kind: "gps", at }));
    return () => {
      live = false;
    };
  }, [chooseLater]);
  const from = useMemo<Position>(() => (chosen.kind === "home" ? HOME_AT : chosen.at), [chosen]);
  const label = chosen.kind === "home" ? HOME_AREA.name : chosen.kind === "gps" ? t("location.yours") : chosen.name;
  return { chosen, from, label, choose, chooseLater };
}
