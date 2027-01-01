"use client";
import { distanceM, formatDistance, type Position } from "@trailaroo/core/client";
import { bearingDeg, type FollowTrail, nearestOnTrail } from "@trailaroo/core/navigation";
import { rt } from "@trailaroo/core/record-i18n";
import { useEffect, useMemo, useState } from "react";
import { Icon } from "@/components/icon";
import { askHeadingPermission, headingNeedsPermission, watchHeading } from "@/lib/recorder/heading";
import { compassText, degreesText, whereText } from "./direction";

export type Way = { to: Position; distM: number; bearing: number };
type Target = "trail" | "start" | "point";

const wayTo = (from: Position, to: Position): Way => ({ to, distM: distanceM(from, to), bearing: bearingDeg(from, to) });

/**
 * Straight lines back: to the nearest point of the trail, to where the recording started, or to a point picked on the
 * map, each with a distance and a bearing, worked out on the phone. Also the compass, which some browsers ask about: only once
 * one of these is used.
 */
export function useWays({ on, here, trail, off, start }: { /** While recording with the map in view: the compass is only read then. */ on: boolean; here?: Position; trail?: FollowTrail; off: boolean; start?: Position }) {
  const [shown, setShown] = useState<Target>();
  const [point, setPoint] = useState<Position>();
  const [picking, setPicking] = useState(false);
  /** Where they were when they picked `point`; undefined until they pick one this time. */
  const [pickedFrom, setPickedFrom] = useState<Position>();
  const [compass, setCompass] = useState<"ask" | "on" | "off">(() => (headingNeedsPermission() ? "ask" : "on"));
  const [heading, setHeading] = useState<number>();
  useEffect(() => (on && compass === "on" ? watchHeading(setHeading) : undefined), [on, compass]);
  const askCompass = () => {
    if (compass === "ask") void askHeadingPermission().then((ok) => setCompass(ok ? "on" : "off"));
  };

  const [lon, lat] = here ?? [];
  const [startLon, startLat] = start ?? [];
  const ways = useMemo(() => {
    const out: Partial<Record<Target, Way>> = {};
    if (lon === undefined || lat === undefined) return out;
    const from: Position = [lon, lat];
    if (trail && off) out.trail = wayTo(from, nearestOnTrail(from, trail));
    if (startLon !== undefined && startLat !== undefined) out.start = wayTo(from, [startLon, startLat]);
    if (point) out.point = wayTo(from, point);
    return out;
  }, [lon, lat, startLon, startLat, trail, off, point]);
  // Off the trail, the line back to it is always drawn; the others when asked for.
  const lines = useMemo(() => {
    if (lon === undefined || lat === undefined) return [];
    return [ways.trail, shown !== "trail" && shown ? ways[shown] : undefined].flatMap((w): Position[][] => (w ? [[[lon, lat], w.to]] : []));
  }, [lon, lat, ways, shown]);

  return {
    ways,
    lines,
    point,
    heading,
    shown,
    picking,
    /** The way to the point as it was picked: read out once, not each time they move. */
    picked: picking && point && pickedFrom ? wayTo(pickedFrom, point) : undefined,
    noCompass: compass === "off",
    show(t: Target) {
      askCompass();
      setShown((s) => (s === t && t !== "trail" ? undefined : t));
    },
    togglePicking() {
      askCompass();
      setPicking((p) => !p);
      setPickedFrom(undefined);
    },
    pick(at: Position) {
      setPoint(at);
      setPickedFrom(here);
      setShown("point");
    },
  };
}
export type Ways = ReturnType<typeof useWays>;

/** "1.2 km in a straight line, to your right, bearing 312° from true north (north-west)". */
export function wayText(way: Way, heading?: number): string {
  const o = { distance: formatDistance(way.distM), bearing: degreesText(way.bearing), compass: compassText(way.bearing) };
  return heading === undefined ? rt("record.back.meta", o) : rt("record.back.metaWhere", { ...o, where: whereText(way.bearing, heading) });
}

function Row({ icon, label, way, heading, pressed, onMap, onPress }: { icon: string; label: string; way: Way; heading?: number; pressed: boolean; onMap: boolean; onPress: () => void }) {
  return (
    <li>
      <button type="button" className="row" aria-pressed={pressed} onClick={onPress}>
        <Icon id={icon} />
        <span className="grow">
          <strong>{label}</strong>
          <span className="meta">{wayText(way, heading)}</span>
        </span>
        {pressed && onMap && <span className="end">{rt("record.back.shown")}</span>}
      </button>
    </li>
  );
}

/**
 * The ways back as rows: each always says its distance and bearing; pressing one draws its line on the map. The one to
 * the trail is drawn all the time they're off it, so it always shows as pressed, and pressing it brings it into view.
 */
export function RouteBack({ ways: w, onMap, onShow }: { ways: Ways; /** There's a map to draw them on. */ onMap: boolean; onShow: (way: Way) => void }) {
  const press = (t: Target) => () => {
    const way = w.ways[t];
    if (way && (t === "trail" || w.shown !== t)) onShow(way);
    w.show(t);
  };
  const { trail, start, point } = w.ways;
  if (!trail && !start && !point) return null;
  return (
    <ul className="rows back">
      {trail && <Row icon="i-route" label={rt("record.back.trail")} way={trail} heading={w.heading} onMap={onMap} pressed onPress={press("trail")} />}
      {start && <Row icon="i-flag" label={rt("record.back.start")} way={start} heading={w.heading} onMap={onMap} pressed={w.shown === "start"} onPress={press("start")} />}
      {point && <Row icon="i-pin" label={rt("record.back.point")} way={point} heading={w.heading} onMap={onMap} pressed={w.shown === "point"} onPress={press("point")} />}
    </ul>
  );
}
