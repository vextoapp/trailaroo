"use client";
import { useEffect, useState } from "react";
import { useLazyTries } from "@/lib/use-lazy";
import { Icon } from "../icon";
import { WhenVisible } from "../when-visible";
import type { WeatherPanelProps } from "./weather-panel";

/** The panel's own words for a forecast that can't load, from the server: the catalogue stays out of first-load JS. */
type Words = { error: string; loading: string; retry: string };

/** For the button that goes once it has worked: if it has the focus then, the section's heading takes it. */
const focusHeading = (el: HTMLElement | null) => () => {
  if (el && el === document.activeElement) document.getElementById("wx-h")?.focus();
};

/** Keeps the weather panel, its strings and Zod out of first-load JS: it loads only as the section nears the screen. */
const load = () => import("./weather-panel");
function WeatherPanel({ words, ...props }: WeatherPanelProps & { words: Words }) {
  const { found: Panel, failures, again } = useLazyTries(load);
  const [asked, setAsked] = useState(false);
  useEffect(() => {
    if (failures) setAsked(false);
  }, [failures]);
  if (Panel && Panel !== "none") return <Panel {...props} />;
  if (!failures) return null;
  return (
    <div className="weather">
      <div className="notice" data-severity="warning" role="status"><Icon id="i-cloud" /><div>{asked ? words.loading : words.error}</div></div>
      <button ref={focusHeading} type="button" className="btn" onClick={() => { setAsked(true); again(); }}>{words.retry}</button>
    </div>
  );
}

export function LazyWeather(props: WeatherPanelProps & { words: Words }) {
  return <WhenVisible minHeight="var(--weather-height)"><WeatherPanel {...props} /></WhenVisible>;
}
