// Stand-in for api.open-meteo.com in e2e: serves the core test fixture, plus rain yesterday, with its times shifted so
// the fixture's "today" (30 Nov 2026) is the real today in Australia/Sydney, and counts the forecast requests it answers:
// GET /count for all of them, GET /count?cell=<id> for one weather cell.
import { readFileSync } from "node:fs";
import { createServer } from "node:http";

const PORT = 3199;
const ZONE = "Australia/Sydney";
const body = JSON.parse(readFileSync(new URL("../../../packages/core/test/fixtures/open-meteo.json", import.meta.url), "utf8"));
const FIXTURE_TODAY = body.daily.time[3]; // epoch seconds of 30 Nov 2026 00:00 in Sydney
// A wet day yesterday, 1 mm an hour from 6 am to 5 pm, so the app's "Likely wet underfoot." (10 mm or more in the
// 72 hours before the fetch) shows at any time of day. Yesterday always lies wholly inside that window.
body.hourly.precipitation = body.hourly.precipitation.map((mm, i) => {
  const hour = (body.hourly.time[i] - FIXTURE_TODAY) / 3600;
  return hour >= -24 + 6 && hour <= -24 + 17 ? 1 : mm;
});

/** Epoch seconds of today's local midnight in `ZONE`. */
function todayMidnight() {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-AU", { timeZone: ZONE, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit" })
      .formatToParts(new Date())
      .map((p) => [p.type, Number(p.value)]),
  );
  const nowS = Math.floor(Date.now() / 1000);
  const offsetS = Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute, parts.second) / 1000 - nowS;
  return Date.UTC(parts.year, parts.month - 1, parts.day) / 1000 - offsetS;
}

// One shift for every time anchors today's midnight exactly. The fixture is in AEDT, so when a DST change falls inside
// the 10 days (or today is in AEST), the other days' times land up to an hour off local midnight. Those still fall on
// the right side of "today", so the app still sees 7 days; only exact local times of other days are off.
function shifted() {
  const by = todayMidnight() - FIXTURE_TODAY;
  const move = (times) => times.map((t) => t + by);
  return {
    ...body,
    hourly: { ...body.hourly, time: move(body.hourly.time) },
    daily: { ...body.daily, time: move(body.daily.time), sunrise: move(body.daily.sunrise), sunset: move(body.daily.sunset) },
  };
}

/** Requests per weather cell, keyed like the app's cell ids. */
const counts = new Map();
createServer((req, res) => {
  const { pathname, searchParams } = new URL(req.url ?? "/", `http://127.0.0.1:${PORT}`);
  res.setHeader("Content-Type", "application/json");
  if (pathname === "/count") {
    const cell = searchParams.get("cell");
    const count = cell ? (counts.get(cell) ?? 0) : [...counts.values()].reduce((a, b) => a + b, 0);
    return res.end(JSON.stringify({ count }));
  }
  if (pathname === "/v1/forecast") {
    const cell = `${Math.floor(Number(searchParams.get("latitude")) * 10)}_${Math.floor(Number(searchParams.get("longitude")) * 10)}`;
    counts.set(cell, (counts.get(cell) ?? 0) + 1);
    return res.end(JSON.stringify(shifted()));
  }
  res.statusCode = 404;
  res.end(JSON.stringify({ error: true, reason: "not found" }));
}).listen(PORT, "127.0.0.1");
