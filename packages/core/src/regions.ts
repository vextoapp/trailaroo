/**
 * Regions the app covers. Adding a region is a config change here, not code (CLAUDE.md > Decisions).
 * bbox is [west, south, east, north] in EPSG:4326 and only speeds up the OSM extract; the state
 * borders decide which trails belong (the box also takes in much of northern Victoria).
 */
export type Region = {
  id: string;
  name: string;
  bbox: [number, number, number, number];
  /** OSM admin_level=4 names; a trail belongs to the region if it starts inside one of these. */
  states: readonly string[];
  /** How far magnetic north (a phone's compass) is east of true north (maps and bearings), in degrees: one figure for the region. */
  declinationDeg: number;
};

export const REGIONS: readonly Region[] = [
  {
    id: "act-nsw",
    name: "ACT and NSW",
    bbox: [140.99, -37.51, 153.64, -28.15],
    states: ["New South Wales", "Australian Capital Territory", "Jervis Bay Territory"],
    // Geoscience Australia's AGRF calculator (https://geomagnetism.ga.gov.au/agrf-calculations/agrf-form), read 23 Dec 2026
    // for that date at sea level: Canberra 12.7, Sydney 12.9, near Albury 12.1, near Byron Bay 11.7, near Eden 13.9 and
    // near Broken Hill 8.5. So it's within about 1.5 degrees for most trails, and about 4 out in the far west.
    declinationDeg: 12.7,
  },
];

export const ACTIVE_REGION: Region = REGIONS[0] as Region;
