import { ACTIVE_REGION, HOME_AREA, LOCATION_KEY, type Position, t } from "@trailaroo/core/client";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { readStored, writeStored } from "./device-store";

export type BBox = [west: number, south: number, east: number, north: number];

/**
 * Where the device is. Every GPS read in the app goes through this interface (CLAUDE.md > Decisions),
 * so the native Capacitor source can replace the browser one in M8.
 */
export interface LocationSource {
  current(): Promise<Position>;
}

export class LocationError extends Error {
  constructor(readonly reason: "denied" | "unavailable" | "timeout") {
    super(`location ${reason}`);
  }
}

/** About 100 m: enough to sort trails, and all that's kept. */
const round3 = (n: number) => Math.round(n * 1000) / 1000;

export const browserLocation: LocationSource = {
  current: () =>
    new Promise((resolve, reject) => {
      if (!("geolocation" in navigator)) return reject(new LocationError("unavailable"));
      navigator.geolocation.getCurrentPosition(
        (p) => resolve([round3(p.coords.longitude), round3(p.coords.latitude)]),
        (e) => reject(new LocationError(e.code === e.PERMISSION_DENIED ? "denied" : e.code === e.TIMEOUT ? "timeout" : "unavailable")),
        { enableHighAccuracy: false, timeout: 10_000, maximumAge: 60_000 },
      );
    }),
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

const isPosition = (v: unknown): v is Position => Array.isArray(v) && v.length === 2 && isNum(v[0], -180, 180) && isNum(v[1], -90, 90);
const isNum = (v: unknown, min: number, max: number): v is number => typeof v === "number" && v >= min && v <= max;
export type Chosen = { kind: "home" } | { kind: "gps"; at: Position } | { kind: "place"; name: string; at: Position; bbox?: BBox };
const isChosen = (v: unknown): v is Chosen => {
  if (typeof v !== "object" || v === null) return false;
  const c = v as Record<string, unknown>;
  if (c.kind === "home") return true;
  if (c.kind === "gps") return isPosition(c.at);
  const box = c.bbox;
  return c.kind === "place" && typeof c.name === "string" && c.name !== "" && isPosition(c.at) && (box === undefined || (Array.isArray(box) && box.length === 4 && box.every((n) => typeof n === "number")));
};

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
    const stored = readStored(LOCATION_KEY, isChosen);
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
