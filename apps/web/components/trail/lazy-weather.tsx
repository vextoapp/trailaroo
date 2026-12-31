"use client";
import { useLazy } from "@/lib/use-lazy";
import { WhenVisible } from "../when-visible";
import type { WeatherPanelProps } from "./weather-panel";

/** Keeps the weather panel, its strings and Zod out of first-load JS: it loads only as the section nears the screen. */
const load = () => import("./weather-panel");
function WeatherPanel(props: WeatherPanelProps) {
  const Panel = useLazy(load);
  return Panel && Panel !== "none" && <Panel {...props} />;
}

export function LazyWeather(props: WeatherPanelProps) {
  return <WhenVisible minHeight="var(--weather-height)"><WeatherPanel {...props} /></WhenVisible>;
}
