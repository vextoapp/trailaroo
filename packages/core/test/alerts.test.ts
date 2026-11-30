import { describe, expect, it } from "vitest";
import {
  type AlertsFile,
  alertsFileSchema,
  isClosed,
  isCurrent,
  isStale,
  nextWindow,
  normaliseName,
  type ParkAlert,
  type SafetyTrail,
  STALE_AFTER_S,
  TRACK_NEAR_M,
  todayIn,
  trailSafety,
} from "../src/alerts";

const NOW = new Date("2026-11-30T02:00:00Z");
const iso = (minAgo: number) => new Date(NOW.getTime() - minAgo * 60_000).toISOString();
const bbox: SafetyTrail["bbox"] = [151.0, -34.2, 151.1, -34.1];

const feeds = (npwsMinAgo: number | null = 5, at: Date = NOW): AlertsFile["feeds"] => {
  const ago = (m: number) => new Date(at.getTime() - m * 60_000).toISOString();
  return {
    rfs: { ok: true, checkedAt: ago(1), lastGoodAt: ago(1), issuedAt: "2026-11-29T19:13:22.000Z" },
    esa: { ok: true, checkedAt: ago(1), lastGoodAt: ago(1) },
    npws: npwsMinAgo === null ? { ok: false, checkedAt: ago(1), error: "HTTP 503" } : { ok: true, checkedAt: ago(1), lastGoodAt: ago(npwsMinAgo) },
  };
};

const alert = (over: Partial<ParkAlert> = {}): ParkAlert => ({
  id: "a1",
  kind: "closure",
  title: "Closed for repairs",
  link: "https://example.org/a1",
  emergency: false,
  updatedAt: iso(100),
  windows: [{ from: "2026-11-29T00:00:00Z", to: "2026-12-05T00:00:00Z" }],
  parks: [{ name: "Royal National Park", whole: true }],
  tracks: [],
  ...over,
});

const file = (parkAlerts: ParkAlert[] = [], over: Partial<AlertsFile> = {}): AlertsFile => ({
  version: 1,
  generatedAt: iso(1),
  feeds: feeds(),
  fire: [
    { district: "Greater Sydney Region", source: "rfs", days: [{ date: "2026-11-30", rating: "moderate", totalFireBan: false }, { date: "2026-12-01", rating: "high", totalFireBan: true }] },
    { district: "Illawarra/Shoalhaven", source: "rfs", days: [{ date: "2026-11-30", rating: "high", totalFireBan: false }, { date: "2026-12-01", rating: "moderate", totalFireBan: false }] },
    { district: "ACT", source: "esa", days: [{ date: "2026-11-30", rating: "extreme", totalFireBan: false }] },
  ],
  parkAlerts,
  ...over,
});

const trail = (over: Partial<SafetyTrail> = {}): SafetyTrail => ({
  name: "Wonga Walk",
  park: "Royal National Park",
  bbox,
  fireDistricts: ["Greater Sydney Region"],
  ...over,
});

const track = (name: string, whole: boolean, at: [number, number] = [151.05, -34.15]) => ({ name, whole, at });

describe("normaliseName", () => {
  it("lowercases, drops accents and punctuation, turns & into and, collapses spaces", () => {
    expect(normaliseName("  Royal  National-Park ")).toBe("royal national park");
    expect(normaliseName("Café & Grill (Walk)")).toBe("cafe and grill walk");
    expect(normaliseName("Barrenjoey Head’s Track")).toBe("barrenjoey heads track");
  });
  it("does not strip words like walk or track", () => {
    expect(normaliseName("Wonga Walk")).not.toBe(normaliseName("Wonga"));
  });
});

describe("windows", () => {
  const a = alert({ windows: [{ from: "2026-12-01T00:00:00Z", to: "2026-12-02T00:00:00Z" }, { from: "2026-12-10T00:00:00Z" }] });
  it("isCurrent: inside a window, open-ended windows never end", () => {
    expect(isCurrent(a, new Date("2026-11-30T00:00:00Z"))).toBe(false);
    expect(isCurrent(a, new Date("2026-12-01T12:00:00Z"))).toBe(true);
    expect(isCurrent(a, new Date("2026-12-05T00:00:00Z"))).toBe(false);
    expect(isCurrent(a, new Date("2027-06-01T00:00:00Z"))).toBe(true);
  });
  it("nextWindow: the next window starting after now", () => {
    expect(nextWindow(a, new Date("2026-11-30T00:00:00Z"))).toEqual({ from: "2026-12-01T00:00:00Z", to: "2026-12-02T00:00:00Z" });
    expect(nextWindow(a, new Date("2026-12-01T12:00:00Z"))).toEqual({ from: "2026-12-10T00:00:00Z" });
    expect(nextWindow(a, new Date("2027-01-01T00:00:00Z"))).toBeUndefined();
  });
});

describe("parks", () => {
  it("a whole-park closure inside its window closes the trail", () => {
    const s = trailSafety(file([alert()]), trail(), NOW);
    expect(s.status).toBe("closed");
    expect(s.alerts).toHaveLength(1);
    expect(s.alerts[0]).toMatchObject({ match: "park", upcoming: false });
    expect(isClosed(file([alert()]), trail(), NOW)).toBe(true);
  });
  it("a part-park closure is only an alert", () => {
    const f = file([alert({ parks: [{ name: "Royal National Park", whole: false }] })]);
    expect(trailSafety(f, trail(), NOW).status).toBe("alert");
    expect(isClosed(f, trail(), NOW)).toBe(false);
  });
  it("a notice is an alert", () => {
    expect(trailSafety(file([alert({ kind: "notice" })]), trail(), NOW).status).toBe("alert");
  });
  it("matches park names after normalising", () => {
    expect(trailSafety(file([alert({ parks: [{ name: "royal  national park", whole: true }] })]), trail(), NOW).status).toBe("closed");
  });
  it("an alert past its last window is dropped", () => {
    const later = new Date("2026-12-06T00:00:00Z");
    const s = trailSafety(file([alert()], { feeds: feeds(5, later) }), trail(), later);
    expect(s.status).toBe("clear");
    expect(s.alerts).toEqual([]);
  });
  it("another park does not match", () => {
    expect(trailSafety(file([alert({ parks: [{ name: "Heathcote National Park", whole: true }] })]), trail(), NOW).status).toBe("clear");
  });
});

describe("tracks", () => {
  const f = (whole: boolean, over: Partial<ParkAlert> = {}) => file([alert({ parks: [{ name: "Royal National Park", whole: false }], tracks: [track("Wonga Walk", whole)], ...over })]);
  it("a whole-track closure that also lists the park closes the trail", () => {
    expect(trailSafety(f(true), trail(), NOW)).toMatchObject({ status: "closed" });
  });
  it("a part-track closure is part-closed", () => {
    expect(trailSafety(f(false), trail(), NOW).status).toBe("part-closed");
  });
  it("matches with no park listed when the track point is 2 km outside the bbox", () => {
    const at: [number, number] = [bbox[2] + 0.02, -34.15];
    const g = file([alert({ parks: [], tracks: [track("Wonga Walk", true, at)] })]);
    expect(trailSafety(g, trail(), NOW)).toMatchObject({ status: "closed" });
    expect(trailSafety(g, trail(), NOW).alerts[0]?.match).toBe("track");
  });
  it("does not match a same-named track 300 km away in another park", () => {
    const g = file([alert({ parks: [{ name: "Kosciuszko National Park", whole: false }], tracks: [track("Wonga Walk", true, [148.3, -36.4])] })]);
    const s = trailSafety(g, trail(), NOW);
    expect(s.status).toBe("clear");
    expect(s.alerts).toEqual([]);
  });
  it("does not match a different name that merely contains the trail's name", () => {
    const g = file([alert({ parks: [{ name: "Royal National Park", whole: false }], tracks: [track("Wonga Walk Loop", true)] })]);
    expect(trailSafety(g, trail({ name: "Wonga Walk" }), NOW).status).toBe("alert");
    expect(trailSafety(g, trail({ name: "Wonga Walk" }), NOW).alerts[0]?.match).toBe("park");
    expect(TRACK_NEAR_M).toBe(5000);
  });
  it("a track closure never closes anything before its window", () => {
    const g = file([alert({ windows: [{ from: "2026-12-03T00:00:00Z" }], parks: [], tracks: [track("Wonga Walk", true)] })]);
    const s = trailSafety(g, trail(), NOW);
    expect(s.status).toBe("alert");
    expect(s.alerts[0]?.upcoming).toBe(true);
  });
});

describe("several windows", () => {
  const a = alert({
    windows: [
      { from: "2026-12-01T00:00:00Z", to: "2026-12-02T00:00:00Z" },
      { from: "2026-12-05T00:00:00Z", to: "2026-12-06T00:00:00Z" },
      { from: "2026-12-10T00:00:00Z", to: "2026-12-11T00:00:00Z" },
    ],
  });
  const at = (d: string) => trailSafety(file([a], { feeds: feeds(5, new Date(d)) }), trail(), new Date(d));
  it("before the first: upcoming alert, not closed", () => {
    const s = at("2026-11-30T00:00:00Z");
    expect(s.status).toBe("alert");
    expect(s.alerts[0]?.upcoming).toBe(true);
  });
  it("inside the second: closed", () => {
    const s = at("2026-12-05T12:00:00Z");
    expect(s.status).toBe("closed");
    expect(s.alerts[0]?.upcoming).toBe(false);
  });
  it("between windows: upcoming", () => {
    const s = at("2026-12-03T00:00:00Z");
    expect(s.status).toBe("alert");
    expect(s.alerts[0]?.upcoming).toBe(true);
  });
  it("after the last: gone", () => {
    const s = at("2026-12-12T00:00:00Z");
    expect(s.status).toBe("clear");
    expect(s.alerts).toEqual([]);
  });
});

describe("fire", () => {
  it("takes the worst rating and any ban across the trail's districts, with the feed's issue time", () => {
    const s = trailSafety(file(), trail({ fireDistricts: ["Greater Sydney Region", "Illawarra/Shoalhaven"] }), NOW);
    expect(s.tracked).toBe("nsw");
    expect(s.fire).toEqual({
      rating: "high",
      totalFireBan: false,
      tomorrow: { rating: "high", totalFireBan: true },
      source: "rfs",
      issuedAt: "2026-11-29T19:13:22.000Z",
    });
  });
  it("a ban in either district is a ban", () => {
    const f = file();
    const g = { ...f, fire: f.fire.map((d) => (d.district === "Illawarra/Shoalhaven" ? { ...d, days: [{ date: "2026-11-30", rating: "moderate" as const, totalFireBan: true }] } : d)) };
    const s = trailSafety(g, trail({ fireDistricts: ["Greater Sydney Region", "Illawarra/Shoalhaven"] }), NOW);
    expect(s.fire).toMatchObject({ totalFireBan: true });
  });
  it("an ACT trail reads the ESA entry, and is act-untracked whatever NPWS says", () => {
    const s = trailSafety(file([alert({ parks: [{ name: "Namadgi National Park", whole: true }] })]), trail({ park: "Namadgi National Park", fireDistricts: ["ACT"] }), NOW);
    expect(s.tracked).toBe("act");
    expect(s.fire).toMatchObject({ rating: "extreme", source: "esa" });
    expect(s.status).toBe("act-untracked");
    expect(s.stale).toEqual([]);
  });
  it("says missing when today's date is not in the data", () => {
    const f = file([], { fire: [{ district: "Greater Sydney Region", source: "rfs", days: [{ date: "2026-11-29", rating: "high", totalFireBan: false }] }] });
    expect(trailSafety(f, trail(), NOW).fire).toBe("missing");
  });
  it("a trail with no fire data for its district is missing", () => {
    expect(trailSafety(file([], { fire: [] }), trail(), NOW).fire).toBe("missing");
  });
  it("todayIn uses Australia/Sydney", () => {
    expect(todayIn(new Date("2026-11-29T14:30:00Z"))).toBe("2026-11-30");
    expect(todayIn(new Date("2026-11-29T12:30:00Z"))).toBe("2026-11-29");
    expect(todayIn(new Date("2026-11-29T14:30:00Z"), "UTC")).toBe("2026-11-29");
  });
});

describe("stale feeds", () => {
  it("STALE_AFTER_S is an hour", () => expect(STALE_AFTER_S).toBe(3600));
  it("61 minutes old with nothing matching: stale and unknown, never clear", () => {
    const s = trailSafety(file([], { feeds: feeds(61) }), trail(), NOW);
    expect(s.stale).toEqual(["npws"]);
    expect(s.status).toBe("unknown");
    expect(s.lastGoodAt).toBe(iso(61));
  });
  it("61 minutes old with a matching closure: still closed", () => {
    const s = trailSafety(file([alert()], { feeds: feeds(61) }), trail(), NOW);
    expect(s.status).toBe("closed");
    expect(s.stale).toEqual(["npws"]);
  });
  it("59 minutes old: fresh and clear", () => {
    const s = trailSafety(file([], { feeds: feeds(59) }), trail(), NOW);
    expect(s.stale).toEqual([]);
    expect(s.status).toBe("clear");
  });
  it("a feed with no lastGoodAt is stale", () => {
    const s = trailSafety(file([], { feeds: feeds(null) }), trail(), NOW);
    expect(s.stale).toEqual(["npws"]);
    expect(s.status).toBe("unknown");
    expect(s.lastGoodAt).toBeUndefined();
  });
  it("an NSW trail depends on rfs and npws; the oldest lastGoodAt is reported", () => {
    const f = file([], { feeds: { ...feeds(10), rfs: { ok: true, checkedAt: iso(1), lastGoodAt: iso(90) } } });
    const s = trailSafety(f, trail(), NOW);
    expect(s.stale).toEqual(["rfs"]);
    expect(s.lastGoodAt).toBe(iso(90));
    expect(s.status).toBe("clear");
  });
  it("an unreadable lastGoodAt counts as stale (fails closed)", () => {
    const f = file([], { feeds: { ...feeds(), npws: { ok: true, checkedAt: iso(1), lastGoodAt: "2026-13-45T99:99:99Z" } } });
    expect(trailSafety(f, trail(), NOW)).toMatchObject({ stale: ["npws"], status: "unknown" });
  });
  it("a border trail (ACT plus NSW) still sees NPWS closures and RFS staleness", () => {
    const border = trail({ park: "Namadgi National Park", fireDistricts: ["ACT", "Southern Ranges"] });
    const closure = alert({ parks: [{ name: "Namadgi National Park", whole: true }] });
    const f = file([closure], {
      feeds: { ...feeds(), rfs: { ok: true, checkedAt: iso(1), lastGoodAt: iso(90) } },
      fire: [
        { district: "ACT", source: "rfs", days: [{ date: "2026-11-30", rating: "catastrophic", totalFireBan: true }] },
        { district: "ACT", source: "esa", days: [{ date: "2026-11-30", rating: "moderate", totalFireBan: false }] },
        { district: "Southern Ranges", source: "rfs", days: [{ date: "2026-11-30", rating: "high", totalFireBan: false }] },
      ],
    });
    const s = trailSafety(f, border, NOW);
    expect(s.tracked).toBe("nsw");
    expect(s.status).toBe("closed");
    expect(s.stale).toEqual(["rfs"]);
    expect(s.fire).toMatchObject({ rating: "high", totalFireBan: false, source: "rfs" });
  });
  it("an ACT trail depends on esa only", () => {
    const f = file([], { feeds: { ...feeds(500), esa: { ok: false, checkedAt: iso(1) } } });
    expect(trailSafety(f, trail({ fireDistricts: ["ACT"] }), NOW).stale).toEqual(["esa"]);
  });
  it("isStale says whether one feed is out of date (Explore's closures filter needs NPWS fresh)", () => {
    expect(isStale(file([], { feeds: feeds(59) }), "npws", NOW)).toBe(false);
    expect(isStale(file([], { feeds: feeds(61) }), "npws", NOW)).toBe(true);
    expect(isStale(file([], { feeds: feeds(null) }), "npws", NOW)).toBe(true);
  });
  it("an untracked trail depends on nothing", () => {
    expect(trailSafety(file([], { feeds: feeds(null) }), trail({ fireDistricts: undefined }), NOW).stale).toEqual([]);
  });
});

describe("coverage", () => {
  it("no districts: untracked", () => {
    const s = trailSafety(file([alert()]), trail({ fireDistricts: undefined }), NOW);
    expect(s.tracked).toBe("none");
    expect(s.status).toBe("untracked");
    expect(s.fire).toBeUndefined();
  });
  it("an NSW trail with no park: not-covered", () => {
    expect(trailSafety(file([alert()]), trail({ park: undefined }), NOW).status).toBe("not-covered");
  });
});

describe("sorting", () => {
  it("closures first, fire-ban notices last, current before upcoming", () => {
    const ban = alert({ id: "ban", kind: "fire-ban", windows: [{ from: "2026-11-01T00:00:00Z" }] });
    const soon = alert({ id: "soon", kind: "closure", windows: [{ from: "2026-12-03T00:00:00Z" }] });
    const safety = alert({ id: "safety", kind: "safety" });
    const closure = alert({ id: "closure" });
    const s = trailSafety(file([ban, soon, safety, closure]), trail(), NOW);
    expect(s.alerts.map((a) => a.alert.id)).toEqual(["closure", "safety", "ban", "soon"]);
  });
});

describe("alertsFileSchema", () => {
  const good = () => JSON.parse(JSON.stringify(file([alert({ tracks: [track("Wonga Walk", true)] })])));
  it("accepts a valid file", () => {
    expect(alertsFileSchema.safeParse(good()).success).toBe(true);
  });
  it("rejects version 2", () => {
    expect(alertsFileSchema.safeParse({ ...good(), version: 2 }).success).toBe(false);
  });
  it("rejects a bad date string", () => {
    expect(alertsFileSchema.safeParse({ ...good(), generatedAt: "yesterday" }).success).toBe(false);
    const g = good();
    g.fire[0].days[0].date = "30/11/2026";
    expect(alertsFileSchema.safeParse(g).success).toBe(false);
  });
  it("rejects an impossible date that matches the pattern", () => {
    expect(alertsFileSchema.safeParse({ ...good(), generatedAt: "2026-13-45T99:99:99Z" }).success).toBe(false);
    const g = good();
    g.fire[0].days[0].date = "2026-13-45";
    expect(alertsFileSchema.safeParse(g).success).toBe(false);
  });
  it("rejects an unknown district", () => {
    const g = good();
    g.fire[0].district = "Narnia";
    expect(alertsFileSchema.safeParse(g).success).toBe(false);
  });
  it("rejects an unknown rating and an unknown alert kind", () => {
    const g = good();
    g.fire[0].days[0].rating = "apocalyptic";
    expect(alertsFileSchema.safeParse(g).success).toBe(false);
    const h = good();
    h.parkAlerts[0].kind = "party";
    expect(alertsFileSchema.safeParse(h).success).toBe(false);
  });
});
