// Stand-in for api.open-meteo.com in e2e: serves the core test fixture with its times shifted so the fixture's
// "today" (30 Nov 2026) is the real today in Australia/Sydney, and counts the forecast requests it answers (GET /count).
import { readFileSync } from "node:fs";
import { createServer } from "node:http";

const PORT = 3199;
const ZONE = "Australia/Sydney";
const body = JSON.parse(readFileSync(new URL("../../../packages/core/test/fixtures/open-meteo.json", import.meta.url), "utf8"));
const FIXTURE_TODAY = body.daily.time[3]; // epoch seconds of 30 Nov 2026 00:00 in Sydney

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

function shifted() {
  const by = todayMidnight() - FIXTURE_TODAY;
  const move = (times) => times.map((t) => t + by);
  return {
    ...body,
    hourly: { ...body.hourly, time: move(body.hourly.time) },
    daily: { ...body.daily, time: move(body.daily.time), sunrise: move(body.daily.sunrise), sunset: move(body.daily.sunset) },
  };
}

let count = 0;
createServer((req, res) => {
  const { pathname } = new URL(req.url ?? "/", `http://127.0.0.1:${PORT}`);
  res.setHeader("Content-Type", "application/json");
  if (pathname === "/count") return res.end(JSON.stringify({ count }));
  if (pathname === "/v1/forecast") {
    count++;
    return res.end(JSON.stringify(shifted()));
  }
  res.statusCode = 404;
  res.end(JSON.stringify({ error: true, reason: "not found" }));
}).listen(PORT, "127.0.0.1");
