// Server-only: GPX and KML downloads for a trail. Not in index.ts (that barrel ships to the browser).
import type { Position } from "./geo";
import { type Activity, type Point, pieces, type Span } from "./recording";
import type { Trail } from "./trail";

const ODBL_URL = "https://opendatacommons.org/licenses/odbl/1-0/";
const CREDIT = "Simplified display geometry from OpenStreetMap; no elevation per point.";

// Control characters XML 1.0 forbids are stripped on purpose.
// biome-ignore lint/suspicious/noControlCharactersInRegex: matching them is the point
const XML_FORBIDDEN = /[\x00-\x08\x0B\x0C\x0E-\x1F\uFFFE\uFFFF]/g;

export function xmlEscape(s: string): string {
  return s
    .replace(XML_FORBIDDEN, "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

const fix = (n: number) => n.toFixed(6);

export function toGpx(trail: Trail, opts: { url: string; appName: string }): string {
  const name = xmlEscape(trail.name);
  const [lon, lat] = trail.start;
  const segs = trail.lines
    .map((line) => `    <trkseg>\n${line.map(([x, y]) => `      <trkpt lat="${fix(y)}" lon="${fix(x)}"/>`).join("\n")}\n    </trkseg>`)
    .join("\n");
  return `<?xml version="1.0" encoding="UTF-8"?>
<gpx version="1.1" creator="${xmlEscape(opts.appName)}" xmlns="http://www.topografix.com/GPX/1/1">
  <metadata>
    <name>${name}</name>
    <desc>${CREDIT}</desc>
    <copyright author="OpenStreetMap contributors"><license>${ODBL_URL}</license></copyright>
    <link href="${xmlEscape(opts.url)}"><text>${name} on ${xmlEscape(opts.appName)}</text></link>
  </metadata>
  <wpt lat="${fix(lat)}" lon="${fix(lon)}"><name>${name} (start)</name></wpt>
  <trk>
    <name>${name}</name>
${segs}
  </trk>
</gpx>
`;
}

export function toKml(trail: Trail, opts: { url: string; appName: string }): string {
  const name = xmlEscape(trail.name);
  const [lon, lat] = trail.start;
  const coords = (line: Position[]) => line.map(([x, y]) => `${fix(x)},${fix(y)}`).join(" ");
  const strings = trail.lines
    .map((line) => `        <LineString><tessellate>1</tessellate><coordinates>${coords(line)}</coordinates></LineString>`)
    .join("\n");
  const description = xmlEscape(`${CREDIT} © OpenStreetMap contributors, ODbL ${ODBL_URL}. ${opts.url}`);
  return `<?xml version="1.0" encoding="UTF-8"?>
<kml xmlns="http://www.opengis.net/kml/2.2">
  <Document>
    <name>${name}</name>
    <Placemark>
      <name>${name}</name>
      <description>${description}</description>
      <MultiGeometry>
${strings}
      </MultiGeometry>
    </Placemark>
    <Placemark>
      <name>${name} (start)</name>
      <description>${description}</description>
      <Point><coordinates>${fix(lon)},${fix(lat)}</coordinates></Point>
    </Placemark>
  </Document>
</kml>
`;
}

/** A recorded hike as GPX 1.1: one track segment per piece, broken where the hiker paused or the signal was lost. */
export function activityToGpx(a: { name: string; activity: Activity; points: Point[]; breaks: Span[] }, o: { appName: string }): string {
  const name = xmlEscape(a.name);
  const segs = pieces(a.points, a.breaks)
    .map((piece) => {
      const pts = piece.map((p) => `      <trkpt lat="${fix(p.lat)}" lon="${fix(p.lon)}">${p.ele === null ? "" : `<ele>${p.ele}</ele>`}<time>${new Date(p.t).toISOString()}</time></trkpt>`);
      return `    <trkseg>\n${pts.join("\n")}\n    </trkseg>`;
    })
    .join("\n");
  return `<?xml version="1.0" encoding="UTF-8"?>
<gpx version="1.1" creator="${xmlEscape(o.appName)}" xmlns="http://www.topografix.com/GPX/1/1">
  <metadata>
    <name>${name}</name>
  </metadata>
  <trk>
    <name>${name}</name>
    <type>${xmlEscape(a.activity)}</type>
${segs}
  </trk>
</gpx>
`;
}
