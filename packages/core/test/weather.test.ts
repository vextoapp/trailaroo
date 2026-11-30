import { describe, expect, it } from "vitest";
import { cellCentre, cellOf, forecastSchema, openMeteoUrl, skyOf, toForecast } from "../src/weather";
import fixture from "./fixtures/open-meteo.json";

// The fixture is a hand-written Australia/Sydney body: 3 past days from 27 Nov 2026 (AEDT, UTC+11) and 7 forecast days.
const DAY0 = Date.UTC(2026, 10, 26, 13) / 1000; // 27 Nov 2026 00:00 AEDT
const H = 3600;
const FETCHED_AT = DAY0 + 3 * 24 * H + 10 * H + 20 * 60; // 30 Nov 2026 10:20 AEDT

describe("cells", () => {
  it("names the 0.1° cell a point is in", () => expect(cellOf([149.13, -35.28])).toBe("-353_1491"));
  it("gives the cell centre", () => expect(cellCentre("-353_1491")).toEqual([149.15, -35.25]));
  it("refuses anything that is not a cell id", () => {
    expect(cellCentre("abc")).toBeUndefined();
    expect(cellCentre("-353_1491_2")).toBeUndefined();
    expect(cellCentre("12345_1")).toBeUndefined();
  });
  it("round-trips: the centre lies in its own cell", () => expect(cellOf(cellCentre("-339_1512") as [number, number])).toBe("-339_1512"));
});

describe("openMeteoUrl", () => {
  it("asks for the cell centre, past rain and a week ahead in local time", () => {
    const url = new URL(openMeteoUrl("https://api.open-meteo.com", [151.25, -33.85]));
    expect(url.origin + url.pathname).toBe("https://api.open-meteo.com/v1/forecast");
    const p = url.searchParams;
    expect(p.get("latitude")).toBe("-33.85");
    expect(p.get("longitude")).toBe("151.25");
    expect(p.get("timezone")).toBe("auto");
    expect(p.get("timeformat")).toBe("unixtime");
    expect(p.get("past_days")).toBe("3");
    expect(p.get("forecast_days")).toBe("7");
    expect(p.get("hourly")).toBe("temperature_2m,precipitation,precipitation_probability,weather_code,wind_speed_10m,wind_gusts_10m,wind_direction_10m");
    expect(p.get("daily")).toBe(
      "weather_code,temperature_2m_max,temperature_2m_min,precipitation_sum,precipitation_probability_max,wind_speed_10m_max,wind_gusts_10m_max,wind_direction_10m_dominant,uv_index_max,sunrise,sunset",
    );
  });
  it("rounds the coordinates to 2 decimals", () => {
    const p = new URL(openMeteoUrl("http://127.0.0.1:3199", [149.15000001, -35.249999])).searchParams;
    expect([p.get("latitude"), p.get("longitude")]).toEqual(["-35.25", "149.15"]);
  });
});

describe("skyOf", () => {
  it("maps WMO codes to a sky", () => {
    expect(skyOf(0)).toBe("clear");
    expect(skyOf(2)).toBe("partly");
    expect(skyOf(3)).toBe("cloudy");
    expect(skyOf(45)).toBe("fog");
    expect(skyOf(53)).toBe("drizzle");
    expect(skyOf(61)).toBe("rain");
    expect(skyOf(81)).toBe("rain");
    expect(skyOf(73)).toBe("snow");
    expect(skyOf(95)).toBe("storm");
  });
});

describe("toForecast", () => {
  const forecast = toForecast("-339_1512", fixture, FETCHED_AT);

  it("keeps the 7 days from today, dated in the trail's time zone", () => {
    expect(forecast.days).toHaveLength(7);
    expect(forecast.days[0]?.date).toBe("2026-11-30");
    expect(forecast.days[6]?.date).toBe("2026-12-06");
    expect(forecast.timezone).toBe("Australia/Sydney");
  });
  it("keeps the current hour and later only", () => {
    expect(forecast.hours[0]?.t).toBe(FETCHED_AT - 20 * 60);
    expect(forecast.hours).toHaveLength(240 - 3 * 24 - 10);
  });
  it("sums the rain in the 72 hours before the fetch", () => expect(forecast.rain72hMm).toBe(4.1)); // 1.2 + 2.5 + 0.4
  it("gives up on the 72 h rain total when more than 6 of the hours are missing", () => {
    // Zero-rain hours inside the window (27 Nov 12:00 onwards), so nulling them leaves the known total at 4.1.
    const withGaps = (n: number) => {
      const precipitation: (number | null)[] = [...fixture.hourly.precipitation];
      for (let i = 0; i < n; i++) precipitation[12 + i] = null;
      return { ...fixture, hourly: { ...fixture.hourly, precipitation } };
    };
    expect(toForecast("-339_1512", withGaps(6), FETCHED_AT).rain72hMm).toBe(4.1);
    expect(toForecast("-339_1512", withGaps(7), FETCHED_AT).rain72hMm).toBeNull();
  });
  it("counts hours the body doesn't cover as missing", () => {
    // Fetched 3 days after the fixture ends: no hour of the window is known.
    expect(toForecast("-339_1512", fixture, FETCHED_AT + 10 * 24 * H).rain72hMm).toBeNull();
  });
  it("carries the cell and the fetch time", () => {
    expect(forecast.cell).toBe("-339_1512");
    expect(forecast.fetchedAt).toBe(FETCHED_AT);
  });
  it("maps a day's fields", () => {
    const d = fixture.daily;
    expect(forecast.days[0]).toEqual({
      date: "2026-11-30",
      sky: skyOf(d.weather_code[3] as number),
      maxC: d.temperature_2m_max[3],
      minC: d.temperature_2m_min[3],
      rainChance: d.precipitation_probability_max[3],
      rainMm: d.precipitation_sum[3],
      windKmh: d.wind_speed_10m_max[3],
      gustKmh: d.wind_gusts_10m_max[3],
      windDir: d.wind_direction_10m_dominant[3],
      uv: d.uv_index_max[3],
      sunrise: d.sunrise[3],
      sunset: d.sunset[3],
    });
  });
  it("produces what forecastSchema accepts", () => expect(forecastSchema.parse(forecast)).toEqual(forecast));
  it("throws on a body missing daily", () => {
    const { daily: _daily, ...rest } = fixture;
    expect(() => toForecast("-339_1512", rest, FETCHED_AT)).toThrow();
  });
});
