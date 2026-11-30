// Stand-in for our CDN's conditions/alerts.json in e2e: one fresh file, its times relative to the moment it's asked for.
// Every feed was checked 2 minutes ago, fire danger is Moderate today and tomorrow in every district, and the fixture
// trail's park (Sydney Harbour National Park) has one current notice that ends 10 minutes from now.
// alerts.spec.ts repeats the title. Tests for other states mock /conditions/alerts.json in the browser instead (e2e/alerts.spec.ts).
import { createServer } from "node:http";

const PORT = 3198;
const DEFAULT_ALERT_TITLE = "Track works near Hermitage Foreshore";

const iso = (offsetMin) => new Date(Date.now() + offsetMin * 60_000).toISOString().replace(/\.\d+Z$/, "Z");
/** YYYY-MM-DD in Sydney, `days` from now. */
const sydneyDate = (days) =>
  new Intl.DateTimeFormat("en-CA", { timeZone: "Australia/Sydney", year: "numeric", month: "2-digit", day: "2-digit" }).format(Date.now() + days * 86_400_000);

function file() {
  const feed = { ok: true, checkedAt: iso(-2), lastGoodAt: iso(-2), issuedAt: iso(-90) };
  const days = [0, 1].map((d) => ({ date: sydneyDate(d), rating: "moderate", totalFireBan: false }));
  return {
    version: 1,
    generatedAt: iso(-2),
    feeds: { rfs: feed, esa: feed, npws: { ok: true, checkedAt: iso(-2), lastGoodAt: iso(-2) } },
    fire: [
      { district: "Greater Sydney Region", source: "rfs", days },
      { district: "ACT", source: "esa", days },
    ],
    parkAlerts: [
      {
        id: "fixture-1",
        kind: "notice",
        title: DEFAULT_ALERT_TITLE,
        link: "https://www.nationalparks.nsw.gov.au/alerts",
        emergency: false,
        updatedAt: iso(-24 * 60),
        windows: [{ from: iso(-24 * 60), to: iso(10) }],
        parks: [{ name: "Sydney Harbour National Park", whole: false }],
        tracks: [],
      },
    ],
  };
}

createServer((req, res) => {
  res.setHeader("Content-Type", "application/json");
  if (new URL(req.url ?? "/", `http://127.0.0.1:${PORT}`).pathname === "/conditions/alerts.json") return res.end(JSON.stringify(file()));
  res.statusCode = 404;
  res.end('{"error":"not found"}');
}).listen(PORT, "127.0.0.1");
