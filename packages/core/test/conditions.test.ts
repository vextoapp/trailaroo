import { describe, expect, it } from "vitest";
import { forecastView, formatTime, type Hint, hints } from "../src/conditions";
import type { Day, Forecast, Hour } from "../src/weather";

// Australia/Sydney in December is AEDT, UTC+11. Day 0 is Tuesday 1 December 2026.
const H = 3600;
const DAY0 = Date.UTC(2026, 10, 30, 13) / 1000; // 1 Dec 2026 00:00 AEDT
const at = (day: number, hour: number, minute = 0) => DAY0 + day * 24 * H + hour * H + minute * 60;
const DATES = ["2026-12-01", "2026-12-02", "2026-12-03", "2026-12-04", "2026-12-05", "2026-12-06", "2026-12-07"];

const day = (date: string, i: number): Day => ({
  date, sky: "clear", maxC: 24, minC: 12, rainChance: 0, rainMm: 0, windKmh: 15, gustKmh: 25, windDir: 315, uv: 9,
  sunrise: at(i, 5, 48), sunset: at(i, 20, 2),
});
const hour = (t: number): Hour => ({ t, sky: "clear", tempC: 22, rainChance: 0, rainMm: 0, windKmh: 15, gustKmh: 25, windDir: 315 });

/** A calm, mild week fetched 10 minutes before `now`, with `change` applied to the hour starting at `when`. */
function forecast(now: number, { rain72hMm = 0, when, change }: { rain72hMm?: number | null; when?: number; change?: Partial<Hour> } = {}): Forecast {
  const hours = Array.from({ length: 7 * 24 }, (_, i) => hour(at(0, i)));
  return {
    cell: "-339_1512", fetchedAt: now - 600, timezone: "Australia/Sydney", rain72hMm,
    days: DATES.map(day),
    hours: hours.map((h) => (h.t === when ? { ...h, ...change } : h)),
  };
}
const calm = { exposed: false };
const kinds = (list: Hint[]) => list.map((h) => h.kind);
const hint = (list: Hint[], kind: Hint["kind"]) => list.find((h) => h.kind === kind);

describe("wet underfoot", () => {
  const now = at(0, 9);
  it("14 mm in the last 72 hours is likely wet, and says how much", () => {
    const wet = hint(hints(forecast(now, { rain72hMm: 14 }), calm, now), "wet");
    expect(wet?.text).toBe("Likely wet underfoot.");
    expect(wet?.because).toBe("Because 14 mm of rain fell in the last 72 hours.");
  });
  it("9.9 mm isn't", () => expect(kinds(hints(forecast(now, { rain72hMm: 9.9 }), calm, now))).not.toContain("wet"));
  it("an unknown rain total says nothing", () => expect(kinds(hints(forecast(now, { rain72hMm: null }), calm, now))).not.toContain("wet"));
});

describe("heat", () => {
  const now = at(0, 10);
  it("33° at 3 pm today is hot this afternoon", () => {
    const heat = hint(hints(forecast(now, { when: at(0, 15), change: { tempC: 33 } }), calm, now), "heat");
    expect(heat?.text).toContain("this afternoon");
    expect(heat?.because).toBe("Because it reaches 33° at 3 pm, over our 32° threshold.");
  });
  it("33° at 8 pm doesn't count", () => {
    expect(kinds(hints(forecast(now, { when: at(0, 20), change: { tempC: 33 } }), calm, now))).not.toContain("heat");
  });
  it("on the third day it names the weekday", () => {
    const heat = hint(hints(forecast(now, { when: at(2, 15), change: { tempC: 33 } }), calm, now), "heat");
    expect(heat?.text).toContain("on Thursday");
  });
  it("the fourth day is beyond what it checks", () => {
    expect(kinds(hints(forecast(now, { when: at(3, 15), change: { tempC: 40 } }), calm, now))).not.toContain("heat");
  });
});

describe("wind", () => {
  const now = at(0, 9);
  it("55 km/h gusts on an exposed trail", () => {
    const wind = hint(hints(forecast(now, { when: at(1, 12), change: { gustKmh: 55 } }), { exposed: true }, now), "wind");
    expect(wind?.text).toContain("tomorrow");
    expect(wind?.because).toBe("Because gusts reach 55 km/h and this trail has open views.");
  });
  it("55 km/h on a sheltered trail says nothing", () => {
    expect(kinds(hints(forecast(now, { when: at(1, 12), change: { gustKmh: 55 } }), calm, now))).not.toContain("wind");
  });
  it("72 km/h on any trail", () => {
    const wind = hint(hints(forecast(now, { when: at(0, 14), change: { gustKmh: 72 } }), calm, now), "wind");
    expect(wind?.text).toContain("today");
    expect(wind?.because).toBe("Because gusts reach 72 km/h.");
  });
});

describe("daylight", () => {
  const usual = { exposed: false, timeS: 3 * H + 10 * 60 };
  it("says when to start to finish before sunset", () => {
    const now = at(0, 13);
    expect(hint(hints(forecast(now), usual, now), "daylight")?.text).toBe("Start by 4:50 pm to finish before sunset at 8:02 pm, at the usual time.");
  });
  it("a loop is unchanged when marked as one", () => {
    const now = at(0, 13);
    const h = hint(hints(forecast(now), { ...usual, routeType: "loop" }, now), "daylight");
    expect(h?.text).toBe("Start by 4:50 pm to finish before sunset at 8:02 pm, at the usual time.");
    expect(h?.because).toBe("Because the usual time for this trail is 3 h 10 min.");
  });
  it("a one-way route allows there and back: twice the time", () => {
    const now = at(0, 10);
    const h = hint(hints(forecast(now), { ...usual, routeType: "one-way" }, now), "daylight");
    // Sunset 8:02 pm minus 6 h 20 min is 1:42 pm, rounded down to 1:40 pm.
    expect(h?.text).toBe("Start by 1:40 pm to be back before sunset at 8:02 pm, at the usual time there and back.");
    expect(h?.because).toBe("Because the usual time there and back is 6 h 20 min.");
  });
  it("a one-way route says starting now finishes after sunset once there and back no longer fits", () => {
    const now = at(0, 14);
    expect(hint(hints(forecast(now), { ...usual, routeType: "one-way" }, now), "daylight")?.text).toBe("Starting now, you'd finish after sunset at 8:02 pm.");
  });
  it("after that, says starting now finishes after sunset", () => {
    const now = at(0, 17);
    expect(hint(hints(forecast(now), usual, now), "daylight")?.text).toBe("Starting now, you'd finish after sunset at 8:02 pm.");
  });
  it("says nothing after sunset", () => {
    const now = at(0, 21);
    expect(kinds(hints(forecast(now), usual, now))).not.toContain("daylight");
  });
  it("needs the usual time", () => {
    const now = at(0, 13);
    expect(kinds(hints(forecast(now), calm, now))).not.toContain("daylight");
  });
});

describe("a forecast with no row for today", () => {
  const now = at(0, 9);
  const noToday = (when: number, gust: number): Forecast => {
    const f = forecast(now, { when, change: { gustKmh: gust } });
    return { ...f, days: f.days.slice(1) };
  };
  it("labels by date: the day after tomorrow is not called tomorrow", () => {
    const wind = hint(hints(noToday(at(2, 12), 80), calm, now), "wind");
    expect(wind?.text).toContain("Thursday");
    expect(wind?.text).not.toContain("tomorrow");
  });
  it("still excludes day 4 and has no today facts", () => {
    expect(kinds(hints(noToday(at(3, 12), 80), calm, now))).not.toContain("wind");
    expect(forecastView(noToday(at(1, 12), 20), now).today).toBeUndefined();
  });
});

describe("forecastView", () => {
  it("drops the days and hours already past", () => {
    const f = forecast(at(0, 9));
    const view = forecastView(f, at(1, 8, 30));
    expect(view.days[0]?.date).toBe("2026-12-02");
    expect(view.days).toHaveLength(6);
    expect(view.hours[0]?.t).toBe(at(1, 8));
  });
  it("is old 7 hours after the fetch, and then nothing is computed", () => {
    const f = forecast(at(0, 9), { rain72hMm: 30 });
    const later = f.fetchedAt + 7 * H;
    expect(forecastView(f, later)).toMatchObject({ old: true, ageS: 7 * H });
    expect(hints(f, { exposed: true, timeS: H }, later)).toEqual([]);
  });
  it("is fresh within 6 hours", () => expect(forecastView(forecast(at(0, 9)), at(0, 9)).old).toBe(false));
});

describe("formatTime", () => {
  it("shows the trail's own time zone", () => {
    const sunset = at(0, 20, 2);
    expect(formatTime(sunset, "Australia/Sydney")).toBe("8:02 pm");
    // Broken Hill keeps South Australian time, 30 minutes behind Sydney.
    expect(formatTime(sunset, "Australia/Broken_Hill")).toBe("7:32 pm");
  });
});
