"use client";
/**
 * LAZY ONLY: load this with next/dynamic (see lazy-weather.tsx), never a static import. It brings the trail-page
 * catalogue and full Zod, which must stay out of first-load JS; the client import guard test allows it for that reason.
 */
import { forecastView, formatAgo, formatFetched, formatHour, formatMm, formatPercent, formatTemp, formatTime, type Hint, hints, uvText, weekday, windFrom } from "@trailaroo/core/conditions";
import { tt } from "@trailaroo/core/trail-i18n";
import { type Forecast, forecastSchema, type Sky } from "@trailaroo/core/weather";
import { type ReactNode, useCallback, useEffect, useRef, useState } from "react";
import { Icon } from "../icon";

export type WeatherPanelProps = { cell: string; exposed: boolean; timeS?: number; routeType?: "loop" | "one-way" };

type State = { status: "loading" } | { status: "error" } | { status: "ok"; forecast: Forecast };

/** A forecast fetched longer ago than this is stale, and a refetch of one just received is skipped (a throttle). */
const REFETCH_AFTER_MS = 10 * 60 * 1000;
const nowS = () => Date.now() / 1000;

const SKY_ICON: Record<Sky, string> = { clear: "i-sun", partly: "i-cloud", cloudy: "i-cloud", fog: "i-cloud", drizzle: "i-rain", rain: "i-rain", storm: "i-rain", snow: "i-cloud" };
const HINT_ICON: Record<Hint["kind"], string> = { wet: "i-rain", heat: "i-sun", wind: "i-wind", daylight: "i-sunset" };
const wind = (speed: number, dir: number) => tt("weather.windSpeed", { speed: Math.round(speed), dir: windFrom(dir) });

function SkyIcon({ sky, small = false }: { sky: Sky; small?: boolean }) {
  return <><Icon id={SKY_ICON[sky]} small={small} /><span className="visually-hidden">{tt(`weather.sky.${sky}`)}</span></>;
}

function Note({ icon, children }: { icon: string; children: ReactNode }) {
  return <div className="notice" data-severity="warning" role="status"><Icon id={icon} /><div>{children}</div></div>;
}

/** The trailhead forecast from our /weather/<cell> route (kept by the service worker for offline), and its computed conditions. */
export default function WeatherPanel({ cell, exposed, timeS, routeType }: WeatherPanelProps) {
  const [state, setState] = useState<State>({ status: "loading" });
  // The view, hints and "last checked" are worked out against `now`, which keeps moving without a fetch,
  // so a kept forecast turns old (and its hints go) on time.
  const [now, setNow] = useState(nowS);
  const [online, setOnline] = useState(true);
  const latest = useRef(0);
  const lastOk = useRef(0);
  const failed = useRef(false);
  const forecastRef = useRef<Forecast | null>(null);

  const load = useCallback((signal?: AbortSignal) => {
    const id = ++latest.current;
    fetch(`/weather/${cell}`, { signal })
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error(`weather ${r.status}`))))
      .then((body: unknown) => {
        const forecast = forecastSchema.parse(body);
        if (id !== latest.current) return; // a newer request has answered or will
        lastOk.current = Date.now();
        forecastRef.current = forecast;
        failed.current = false;
        setState({ status: "ok", forecast });
        setNow(nowS());
      })
      .catch((e: unknown) => {
        if (signal?.aborted) return;
        console.warn("Weather didn't load:", e instanceof Error ? e.message : String(e));
        if (id !== latest.current) return;
        failed.current = true;
        setState((s) => (s.status === "ok" ? s : { status: "error" })); // keep the last forecast; it ages on its own
        setNow(nowS());
      });
  }, [cell]);

  useEffect(() => {
    const tick = setInterval(() => setNow(nowS()), 60_000);
    return () => clearInterval(tick);
  }, []);

  useEffect(() => {
    const ctrl = new AbortController();
    load(ctrl.signal);
    // A tab left open comes back to a fresh forecast, so past hours and old hints don't linger.
    // Staleness comes from the forecast's own fetchedAt (a cached copy can be hours old when first received).
    const stale = () => {
      const f = forecastRef.current;
      return f !== null && nowS() - f.fetchedAt >= REFETCH_AFTER_MS / 1000;
    };
    // Tab switches are throttled: no refetch within 10 minutes of receiving a forecast.
    const onShow = () => document.visibilityState === "visible" && (failed.current || (stale() && Date.now() - lastOk.current >= REFETCH_AFTER_MS)) && load(ctrl.signal);
    // Coming back online retries a failed load and refreshes a stale forecast at once, even one received offline moments ago.
    const onOnline = () => (failed.current || stale()) && load(ctrl.signal);
    document.addEventListener("visibilitychange", onShow);
    window.addEventListener("online", onOnline);
    return () => {
      ctrl.abort();
      document.removeEventListener("visibilitychange", onShow);
      window.removeEventListener("online", onOnline);
    };
  }, [load]);

  useEffect(() => {
    const update = () => setOnline(navigator.onLine);
    update();
    window.addEventListener("online", update);
    window.addEventListener("offline", update);
    return () => {
      window.removeEventListener("online", update);
      window.removeEventListener("offline", update);
    };
  }, []);

  if (state.status === "loading") return <p className="meta" role="status">{tt("weather.loading")}</p>;
  if (state.status === "error") {
    return <div className="weather"><p className="meta">{tt("weather.source")}</p><Note icon="i-cloud">{tt("weather.error")}</Note><button type="button" className="btn" onClick={() => {
      setState({ status: "loading" });
      load();
    }}>{tt("weather.retry")}</button></div>;
  }

  const { forecast: f } = state;
  const tz = f.timezone;
  const view = forecastView(f, now);
  const today = view.today;
  const computed = hints(f, { exposed, timeS, routeType }, now);
  const fetched = formatFetched(f.fetchedAt, now, tz);
  const source = tt("conditions.source", { time: formatTime(f.fetchedAt, tz) });

  return (
    <div className="weather">
      <p className="meta">{tt("weather.sourceUpdated", { when: fetched })}</p>
      {!online && <Note icon="i-cloud-off">{tt("weather.offline", { ago: formatAgo(view.ageS) })}</Note>}
      {view.old && <Note icon="i-cloud">{tt("weather.old", { when: fetched })}</Note>}
      <div className="card card-pad weather">
        <ul className="days" aria-label={tt("weather.days")}>
          {view.days.map((d) => (
            <li key={d.date}>
              <strong>{d === today ? tt("weather.today") : weekday(d.date, true)}</strong>
              <SkyIcon sky={d.sky} />
              <span><span className="visually-hidden">{tt("weather.high")} </span>{formatTemp(d.maxC)}</span>
              <span className="meta"><span className="visually-hidden">{tt("weather.low")} </span>{formatTemp(d.minC)}</span>
            </li>
          ))}
        </ul>
        <p className="wx-facts">
          {today && <span><Icon id="i-sun" small />{uvText(today.uv)}</span>}
          {today && <span><Icon id="i-wind" small />{tt("weather.wind", { wind: wind(today.windKmh, today.windDir) })}</span>}
          {today && <span><Icon id="i-rain" small />{tt("weather.rainChance", { percent: formatPercent(today.rainChance) })}</span>}
          <span><Icon id="i-rain" small />{f.rain72hMm === null ? tt("weather.rain72hUnknown") : tt(view.old ? "weather.rain72hOld" : "weather.rain72h", { mm: formatMm(f.rain72hMm), when: fetched })}</span>
          {today && <span><Icon id="i-sunset" small />{tt("weather.sun", { sunrise: formatTime(today.sunrise, tz), sunset: formatTime(today.sunset, tz) })}</span>}
        </p>
        <details className="text-version">
          <summary>{tt("weather.hourByHour")}</summary>
          {/* biome-ignore lint/a11y/noNoninteractiveTabindex: a horizontally scrolling region needs keyboard access (WCAG 2.1.1) */}
          <section className="hours" tabIndex={0} aria-label={tt("weather.hours.caption")}>
            <table>
              <caption className="visually-hidden">{tt("weather.hours.caption")}</caption>
              <thead>
                <tr>
                  <th scope="col">{tt("weather.hours.time")}</th>
                  <th scope="col"><span className="visually-hidden">{tt("weather.hours.sky")}</span></th>
                  <th scope="col">{tt("weather.hours.temp")}</th>
                  <th scope="col">{tt("weather.hours.rain")}</th>
                  <th scope="col">{tt("weather.hours.wind")}</th>
                </tr>
              </thead>
              <tbody>
                {view.hours.slice(0, 24).map((h) => (
                  <tr key={h.t}>
                    <th scope="row">{formatHour(h.t, tz)}</th>
                    <td><SkyIcon sky={h.sky} small /></td>
                    <td>{formatTemp(h.tempC)}</td>
                    <td>{formatPercent(h.rainChance)}</td>
                    <td>{wind(h.windKmh, h.windDir)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </section>
        </details>
      </div>
      {computed.length > 0 && (
        <div className="wx-conditions">
          <h3>{tt("conditions.heading")}</h3>
          {computed.map((h) => (
            <div key={h.kind} className="notice" data-severity="warning" role="note">
              <Icon id={HINT_ICON[h.kind]} />
              <div><span className="computed">{tt("conditions.computed")}</span><strong>{h.text}</strong></div>
              <p className="src">{h.because} {source}</p>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
