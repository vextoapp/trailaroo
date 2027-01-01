"use client";
import { t } from "@trailaroo/core/client";
import { type ComponentProps, useEffect, useRef } from "react";
import { isRecording } from "@/lib/recorder/recording-flag";
import { reloadIfAnswered } from "@/lib/reload-if-answered";
import { useMapCode } from "@/lib/use-map-code";
import { NoMap } from "./no-map";

const load = () => import("./trail-map");

/** Keeps MapLibre out of the first-load bundle (CLAUDE.md > Performance budget). */
export function LazyMap(props: ComponentProps<Awaited<ReturnType<typeof load>>["default"]>) {
  const { Shown: TrailMap, why, failures, again, onCannot } = useMapCode(load);
  const asked = useRef(false);
  /** Whether the page is still up with its map missing for want of its code. */
  const missing = useRef(false);
  useEffect(() => {
    missing.current = why === "failed" || why === "loading";
    return () => {
      missing.current = false;
    };
  }, [why]);
  // After a new release an open page asks for files that are gone, and only a fresh page knows the new ones. Never
  // while a hike is recording (it would leave a gap in the track), nor over a sheet someone is filling in.
  useEffect(() => {
    if (!failures || !asked.current) return;
    asked.current = false;
    void reloadIfAnswered(() => missing.current && !isRecording() && !document.querySelector("dialog[open]"));
  }, [failures]);
  if (why) return <NoMap why={why} rest={t(props.mode === "one" ? "map.routeInWords" : "map.inList")} onAgain={() => { asked.current = true; again(); }} />;
  return TrailMap && <TrailMap {...props} onCannot={onCannot} />;
}
