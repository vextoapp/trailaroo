"use client";
import { t } from "@trailaroo/core/client";
import { type ComponentProps, useEffect, useRef } from "react";
import { useMapCode } from "@/lib/use-map-code";
import { NoMap } from "./no-map";

const load = () => import("./trail-map");

/** After a new release an open page asks for files that are gone, and only a fresh page knows the new ones. Not without an answer from the server: the page would be lost too. */
async function reloadIfAnswered(): Promise<void> {
  const res = await fetch(location.href, { method: "HEAD", cache: "no-store" }).catch(() => undefined);
  if (res?.ok) location.reload();
}

/** Keeps MapLibre out of the first-load bundle (CLAUDE.md > Performance budget). */
export function LazyMap(props: ComponentProps<Awaited<ReturnType<typeof load>>["default"]>) {
  const { Shown: TrailMap, why, failures, again, onCannot } = useMapCode(load);
  const asked = useRef(false);
  useEffect(() => {
    if (!failures || !asked.current) return;
    asked.current = false;
    void reloadIfAnswered();
  }, [failures]);
  if (why) return <NoMap why={why} rest={t(props.mode === "one" ? "map.routeInWords" : "map.inList")} onAgain={() => { asked.current = true; again(); }} />;
  return TrailMap && <TrailMap {...props} onCannot={onCannot} />;
}
