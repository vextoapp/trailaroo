import { readFileSync } from "node:fs";
import { alertsFileSchema } from "@trailaroo/core";
import { afterEach, describe, expect, it, vi } from "vitest";
import { parseEsa } from "../src/feeds/esa";
import { fetchFeed } from "../src/feeds/fetch";
import { parseNpws } from "../src/feeds/npws";
import { parseRfs } from "../src/feeds/rfs";

const read = (f: string) => readFileSync(new URL(`./fixtures/${f}`, import.meta.url), "utf8");
const rfsXml = read("fdrToban.xml");
const esaXml = read("firedangerrating.xml");
const npws = JSON.parse(read("npws.json")) as { Alerts: { AlertId: string }[] };
const HTML = "<!doctype html><html><body>Maintenance</body></html>";
const LAST_MODIFIED = "Sun, 29 Nov 2026 19:13:22 GMT";

const wrap = (parts: { fire?: unknown[]; parkAlerts?: unknown[] }) => {
  const feed = { ok: true, checkedAt: "2026-11-30T00:00:00Z" };
  return { version: 1, generatedAt: "2026-11-30T00:00:00Z", feeds: { rfs: feed, esa: feed, npws: feed }, fire: [], parkAlerts: [], ...parts };
};

describe("parseRfs", () => {
  const r = parseRfs(rfsXml, LAST_MODIFIED);
  it("gives the 20 NSW districts and skips ACT", () => {
    expect(r.fire).toHaveLength(20);
    expect(r.fire.some((f) => f.district === "ACT")).toBe(false);
    expect(r.fire.every((f) => f.source === "rfs")).toBe(true);
  });
  it("dates today and tomorrow in Sydney from Last-Modified", () => {
    expect(r.issuedAt).toBe("2026-11-29T19:13:22.000Z");
    const far = r.fire.find((f) => f.district === "Far Western");
    expect(far?.days).toEqual([
      { date: "2026-11-30", rating: "moderate", totalFireBan: false },
      { date: "2026-12-01", rating: expect.any(String), totalFireBan: false },
    ]);
  });
  it("fails without Last-Modified, rather than dating the feed by the fetch time", () => {
    expect(() => parseRfs(rfsXml, null)).toThrow(/Last-Modified/);
    expect(() => parseRfs(rfsXml, "")).toThrow(/Last-Modified/);
  });
  it("fails on an unreadable Last-Modified", () => expect(() => parseRfs(rfsXml, "yesterday-ish")).toThrow(/Last-Modified/));
  it("validates against the alerts file schema", () => {
    expect(alertsFileSchema.safeParse(wrap({ fire: r.fire })).success).toBe(true);
  });
  it("rejects html", () => expect(() => parseRfs(HTML, LAST_MODIFIED)).toThrow());
  it("rejects missing districts", () => {
    const cut = rfsXml.replace(/<District>\s*<Name>Far Western<\/Name>[\s\S]*?<\/District>/, "");
    expect(cut).not.toBe(rfsXml);
    expect(() => parseRfs(cut, LAST_MODIFIED)).toThrow(/Far Western/);
  });
  it("rejects an unknown rating word", () => {
    expect(() => parseRfs(rfsXml.replace("<DangerLevelToday>MODERATE", "<DangerLevelToday>SEVERE"), LAST_MODIFIED)).toThrow(/SEVERE/);
  });
});

describe("parseEsa", () => {
  const r = parseEsa(esaXml, new Date("2026-11-29T19:50:00Z"));
  it("gives the one ACT district", () => {
    expect(r.issuedAt).toBe("2026-11-29T19:46:20.000Z");
    expect(r.fire).toEqual([
      {
        district: "ACT",
        source: "esa",
        days: [
          { date: "2026-11-30", rating: "none", totalFireBan: false },
          { date: "2026-12-01", rating: "moderate", totalFireBan: false },
        ],
      },
    ]);
  });
  it("validates against the alerts file schema", () => {
    expect(alertsFileSchema.safeParse(wrap({ fire: r.fire })).success).toBe(true);
  });
  it("rejects html", () => expect(() => parseEsa(HTML, new Date())).toThrow());
  it("fails without a lastBuildDate", () => expect(() => parseEsa(esaXml.replace(/<lastBuildDate>[^<]*<\/lastBuildDate>/, ""), new Date())).toThrow(/lastBuildDate/));
  it("fails on an unreadable lastBuildDate", () =>
    expect(() => parseEsa(esaXml.replace(/<lastBuildDate>[^<]*<\/lastBuildDate>/, "<lastBuildDate>soon</lastBuildDate>"), new Date())).toThrow(/lastBuildDate/));
  describe("lastBuildDate on a 12-hour clock with no am/pm", () => {
    const at = (built: string, now: string) =>
      parseEsa(esaXml.replace(/<lastBuildDate>[^<]*<\/lastBuildDate>/, `<lastBuildDate>${built}</lastBuildDate>`), new Date(now));
    it("reads a late-evening time as pm", () =>
      expect(at("Tue, 02 Dec 2026 11:54:25 +1100", "2026-12-02T12:58:00Z").issuedAt).toBe("2026-12-02T12:54:25.000Z"));
    it("reads 12 just after midnight as 00", () => {
      const r = at("Wed, 03 Dec 2026 12:05:00 +1100", "2026-12-02T13:09:00Z");
      expect(r.issuedAt).toBe("2026-12-02T13:05:00.000Z");
      expect(r.fire[0]?.days[0]?.date).toBe("2026-12-03");
    });
    it("reads a morning time as am", () =>
      expect(at("Wed, 03 Dec 2026 9:10:02 +1100", "2026-12-02T22:12:00Z").issuedAt).toBe("2026-12-02T22:10:02.000Z"));
    it("allows a build time up to 5 minutes ahead of our clock", () =>
      expect(at("Thu, 03 Dec 2026 9:10:00 +1100", "2026-12-02T22:05:00Z").issuedAt).toBe("2026-12-02T22:10:00.000Z"));
    it("rejects a build time further ahead than that", () =>
      expect(() => at("Thu, 03 Dec 2026 9:10:00 +1100", "2026-12-02T22:04:00Z")).toThrow(/future/));
    it("reads 12 at midday as noon", () =>
      expect(at("Wed, 03 Dec 2026 12:05:00 +1100", "2026-12-03T01:09:00Z").issuedAt).toBe("2026-12-03T01:05:00.000Z"));
  });
  it("rejects a feed with no ACT district", () => expect(() => parseEsa(esaXml.replace("<Name>ACT</Name>", "<Name>Other</Name>"), new Date())).toThrow(/ACT/));
});

describe("parseNpws", () => {
  const alerts = parseNpws(npws);
  const byTitle = (t: string) => alerts.filter((a) => a.title.includes(t));
  it("keeps the Whiskey Creek closure with two whole tracks", () => {
    const a = byTitle("Upcoming closure today due to roadworks")[0];
    expect(a?.kind).toBe("closure");
    expect(a?.tracks.map((t) => [t.name, t.whole]).sort()).toEqual([
      ["Unicorn Falls walking track", true],
      ["Whiskey Creek walk", true],
    ]);
    expect(a?.windows).toEqual([{ from: "2026-11-30T05:31:00.000Z", to: "2026-12-18T04:30:00.000Z" }]);
    expect(a?.link).toBe("https://www.nationalparks.nsw.gov.au/things-to-do/walking-tracks/whiskey-creek-walk");
  });
  it("covers every kind and keeps every window of a multi-window alert", () => {
    expect(new Set(alerts.map((a) => a.kind))).toEqual(new Set(["closure", "bushfire", "safety", "notice", "fire-ban"]));
    expect(alerts.some((a) => a.windows.length === 2)).toBe(true);
  });
  it("links a park alert to the park's local alerts", () => {
    expect(alerts.find((a) => a.parks.length)?.link).toMatch(/\/visit-a-park\/parks\/.+\/local-alerts$/);
  });
  it("drops an alert that names neither a park nor a track", () => {
    expect(alerts.some((a) => a.id === "9ae70b96-7cde-4ad3-b885-05c1f0ae3bb9")).toBe(false);
    expect(alerts).toHaveLength(npws.Alerts.length - 1);
  });
  it("gives a closed-ended and an open-ended window", () => {
    expect(alerts.some((a) => a.windows.some((w) => w.to === undefined))).toBe(true);
  });
  it("gives an alert with no times one open window from its first publish date", () => {
    const first = structuredClone(npws.Alerts[1]) as Record<string, unknown>;
    first.AlertDateTimes = [];
    const [a] = parseNpws({ Alerts: [first] });
    expect(a?.windows).toEqual([{ from: expect.stringMatching(/Z$/) }]);
    expect(a?.windows[0]?.to).toBeUndefined();
  });
  it("reads NPWS's \"Total fire ban\" type as a fire ban, not an unknown notice (seen live 2 to 9 Dec 2026)", () => {
    const ban = { ...(structuredClone(npws.Alerts[1]) as object), Type: "Total fire ban" };
    const warn = vi.fn();
    expect(parseNpws({ Alerts: [ban] }, undefined, warn)[0]?.kind).toBe("fire-ban");
    expect(warn).not.toHaveBeenCalled();
  });
  it("treats an unknown type as a notice", () => {
    const odd = { ...(structuredClone(npws.Alerts[1]) as object), Type: "Mystery" };
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    expect(parseNpws({ Alerts: [odd] })[0]?.kind).toBe("notice");
  });
  it("treats a type named like an Object property (\"constructor\") as an unknown type, not a crash", () => {
    const odd = { ...(structuredClone(npws.Alerts[1]) as object), Type: "constructor" };
    const warn = vi.fn();
    const [a] = parseNpws({ Alerts: [odd] }, undefined, warn);
    expect(a?.kind).toBe("notice");
    expect(warn).toHaveBeenCalledTimes(1);
    expect(alertsFileSchema.safeParse(wrap({ parkAlerts: [a] })).success).toBe(true);
  });
  it("fails when no alert names a park or track any more (NPWS renamed its location labels)", () => {
    const renamed = {
      Alerts: npws.Alerts.map((raw) => {
        const a = structuredClone(raw) as unknown as { Locations: Record<string, unknown>[] };
        return { ...a, Locations: a.Locations.map((l) => ({ ...l, Type: "National park", PrimaryIdentity: "National park" })) };
      }),
    };
    expect(() => parseNpws(renamed)).toThrow(/park or walking track/);
  });
  it("fails when under a quarter of the alerts name a park or track", () => {
    const venue = { Locations: [{ Type: "EventVenue", PrimaryIdentity: "", Name: null }] };
    const one = structuredClone(npws.Alerts[1]);
    expect(() => parseNpws({ Alerts: [one, venue, venue, venue, venue] })).toThrow(/1 of 5/);
    expect(parseNpws({ Alerts: [one, venue, venue, venue] })).toHaveLength(1);
  });
  it("validates against the alerts file schema", () => {
    expect(alertsFileSchema.safeParse(wrap({ parkAlerts: alerts })).success).toBe(true);
  });
  it("rejects html", () => expect(() => parseNpws(HTML)).toThrow());
  it("rejects zero alerts", () => expect(() => parseNpws({ Alerts: [] })).toThrow());
  it("ignores a malformed location that is dropped, but not one that is kept", () => {
    const base = structuredClone(npws.Alerts[1]) as unknown as { Locations: object[] };
    const camp = { Type: "Campground", PrimaryIdentity: "Camping", Name: null };
    expect(() => parseNpws({ Alerts: [{ ...base, Locations: [...base.Locations, camp] }] })).not.toThrow();
    const park = { Type: "Park", PrimaryIdentity: "Tier 1", Name: null };
    expect(() => parseNpws({ Alerts: [{ ...base, Locations: [park] }] })).toThrow();
  });
  it("drops an alert with no park or track without reading its other fields", () => {
    const venue = { Locations: [{ Type: "EventVenue", PrimaryIdentity: "", Name: null }] };
    expect(parseNpws({ Alerts: [venue, structuredClone(npws.Alerts[1])] })).toHaveLength(1);
  });
  it("rejects an impossible calendar date rather than rolling it over", () => {
    for (const when of ["2026-02-30T00:00:00", "2026-02-30 00:00:00Z", "2026-02-30Z", "2026-04-31T10:00:00Z", "2026-11-30T24:30:00", "2026-11-30T10:60:00"]) {
      const bad = { ...(structuredClone(npws.Alerts[1]) as object), AlertDateTimes: [{ StartDateTimeUtc: when }] };
      expect(() => parseNpws({ Alerts: [bad] })).toThrow(when);
    }
    const leap = { ...(structuredClone(npws.Alerts[1]) as object), AlertDateTimes: [{ StartDateTimeUtc: "2028-02-29T00:00:00.1234567" }] };
    expect(parseNpws({ Alerts: [leap] })[0]?.windows).toEqual([{ from: "2028-02-29T00:00:00.123Z" }]);
  });
  it("rejects an unreadable date", () => {
    const bad = { ...(structuredClone(npws.Alerts[1]) as object), AlertDateTimes: [{ StartDateTimeUtc: "soon" }] };
    expect(() => parseNpws({ Alerts: [bad] })).toThrow(/soon/);
  });
});

describe("fetchFeed", () => {
  afterEach(() => vi.unstubAllGlobals());
  const stub = (res: Response) => {
    const f = vi.fn(async () => res);
    vi.stubGlobal("fetch", f);
    return f;
  };
  it("returns the text and Last-Modified, sending our User-Agent", async () => {
    const f = stub(new Response("<x/>", { headers: { "content-type": "application/xml", "last-modified": LAST_MODIFIED } }));
    await expect(fetchFeed("https://example.test/f", { timeoutMs: 1000 })).resolves.toEqual({ text: "<x/>", lastModified: LAST_MODIFIED });
    const init = (f.mock.calls[0] as unknown as [string, RequestInit])[1];
    expect(init.headers).toMatchObject({ "User-Agent": expect.stringContaining("TrailarooConditions/0.1"), "Accept-Encoding": "gzip" });
  });
  it("throws HTTP 503 on a non-2xx", async () => {
    stub(new Response("no", { status: 503 }));
    await expect(fetchFeed("https://example.test/f", { timeoutMs: 1000 })).rejects.toThrow("HTTP 503");
  });
  it("passes any body on, whatever its Content-Type: the parsers reject an HTML page", async () => {
    stub(new Response("<x/>", { headers: { "content-type": "text/html; charset=utf-8" } }));
    await expect(fetchFeed("https://example.test/f", { timeoutMs: 1000 })).resolves.toEqual({ text: "<x/>", lastModified: null });
  });
});
