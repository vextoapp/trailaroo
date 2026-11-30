import { describe, expect, it } from "vitest";
import { toGpx, toKml, xmlEscape } from "../src/exports";
import type { Trail } from "../src/trail";

const trail: Trail = {
  id: "01900000-0000-7000-8000-000000000000",
  slug: "tom-1",
  osmId: 1,
  name: "Tom & Jerry's <Loop>",
  family: "foot",
  lengthM: 2400,
  start: [149.1234567, -35.2812345],
  bbox: [149, -36, 150, -35],
  lines: [
    [[149.1234567, -35.2812345], [149.2, -35.3], [149.3, -35.4]],
    [[149.5, -35.5], [149.6, -35.6]],
  ],
};
const opts = { url: "https://example.test/trails/tom-1", appName: "TestApp" };

describe("xmlEscape", () => {
  it("escapes the five XML characters", () => {
    expect(xmlEscape(`a & b < c > d " e '`)).toBe("a &amp; b &lt; c &gt; d &quot; e &apos;");
  });
});

describe("xmlEscape control characters", () => {
  it("strips characters XML 1.0 forbids", () => {
    expect(xmlEscape("a\u0000b\u000Bc\u001Fd\te\nf")).toBe("abcd\te\nf");
  });
});

describe("toGpx", () => {
  const gpx = toGpx(trail, opts);
  it("is GPX 1.1 with the app as creator and an escaped name", () => {
    expect(gpx).toContain('<gpx version="1.1" creator="TestApp"');
    expect(gpx).toContain("Tom &amp; Jerry&apos;s &lt;Loop&gt;");
    expect(gpx).not.toContain("<Loop>");
  });
  it("has one trkseg per line and every vertex as a trkpt, to 6 decimals", () => {
    expect(gpx.match(/<trkseg>/g)).toHaveLength(2);
    expect(gpx.match(/<trkpt /g)).toHaveLength(5);
    expect(gpx).toContain('<trkpt lat="-35.281234" lon="149.123457"/>');
  });
  it("orders metadata as the GPX 1.1 schema requires: name, desc, copyright, link", () => {
    const at = (tag: string) => gpx.indexOf(`<${tag}`);
    expect(at("name")).toBeLessThan(at("desc"));
    expect(at("desc")).toBeLessThan(at("copyright"));
    expect(at("copyright")).toBeLessThan(at("link"));
  });
  it("escapes the url and app name in attributes", () => {
    const out = toGpx(trail, { url: 'https://x.test/a?b=1&c="2"', appName: 'A&"B' });
    expect(out).toContain('creator="A&amp;&quot;B"');
    expect(out).toContain('<link href="https://x.test/a?b=1&amp;c=&quot;2&quot;">');
  });
  it("credits OSM, links the page and states the geometry limits", () => {
    expect(gpx).toContain('<copyright author="OpenStreetMap contributors">');
    expect(gpx).toContain("https://opendatacommons.org/licenses/odbl/1-0/");
    expect(gpx).toContain("https://example.test/trails/tom-1");
    expect(gpx).toContain("Simplified display geometry from OpenStreetMap; no elevation per point.");
    expect(gpx.match(/<wpt /g)).toHaveLength(1);
  });
});

describe("toKml", () => {
  const kml = toKml(trail, opts);
  it("is KML 2.2 with a MultiGeometry of LineStrings and the start as a second Placemark", () => {
    expect(kml).toContain('xmlns="http://www.opengis.net/kml/2.2"');
    expect(kml.match(/<Placemark>/g)).toHaveLength(2);
    expect(kml.match(/<LineString>/g)).toHaveLength(2);
    expect(kml).toContain("<MultiGeometry>");
    expect(kml).toContain("Tom &amp; Jerry&apos;s &lt;Loop&gt;");
  });
  it("writes coordinates as lon,lat pairs", () => {
    expect(kml).toContain("149.123457,-35.281234 149.200000,-35.300000");
    expect(kml).toContain("OpenStreetMap contributors");
  });
});
