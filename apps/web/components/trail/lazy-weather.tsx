"use client";
import dynamic from "next/dynamic";
import { WhenVisible } from "../when-visible";
import type { WeatherPanelProps } from "./weather-panel";

/** Keeps the weather panel, its strings and Zod out of first-load JS: it loads only as the section nears the screen. */
const WeatherPanel = dynamic(() => import("./weather-panel"), { ssr: false });

export function LazyWeather(props: WeatherPanelProps) {
  return <WhenVisible minHeight="var(--weather-height)"><WeatherPanel {...props} /></WhenVisible>;
}
