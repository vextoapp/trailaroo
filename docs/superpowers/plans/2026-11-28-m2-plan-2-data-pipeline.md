# M2 plan 2: data pipeline. Implementation plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** The nightly trail build gives every trail the data plans 3–6 need: surface along the route, fire weather districts, points of interest, top sights with Wikidata descriptions, honest feature and suitability tags with their evidence, and photo positions. It also writes a place list for unified search.

**Architecture:** Each new piece of data is a pure, tested function in `packages/core` plus a thin pipeline step in `infra/pipelines` that feeds it OSM, CAPAD or boundary data, the same shape as `parks.ts` and `trail-stats.ts`. Per-trail data goes into `trails.json` (one file, one schema, so the nightly diff and PR keep working). The place list is a separate `packages/core/data/places.json`, because the browser loads it on demand (plan 3 serves it). Area and point features come from one small OSM extract cut to the trails' bounding boxes, so CI memory and time stay low.

**Tech Stack:** TypeScript (strict), Zod 4, Vitest, osmium-tool (`extract`, `tags-filter`, `export -f geojsonseq`), tsx, GitHub Actions.

**Spec:** `docs/superpowers/specs/2026-11-27-m2-explore-trail-pages-design.md`, suggested order step 3 ("Pipeline: place list, POIs, surface per way, derived tags with source, top sights, photo coordinates") plus the fire weather district from "Who matches what". SPEC > Open data sources.

## Global Constraints

- One PR, branch `claude/beautiful-gould-8c64e3`. Ask before pushing, before merging and before any data download (Task 2's boundary file is the only new one; the OSM extract and CAPAD already sit in the main checkout's `.data/`, linked into the worktree).
- Never call public OSM, Overpass or Nominatim. Wikidata's API (`www.wikidata.org/w/api.php`) is called by the pipeline only, never by the app, with the same polite User-Agent, delay and backoff as `trail-photos.ts`.
- TypeScript strict, no `any`, Zod at every file boundary (every JSON read is parsed with its schema).
- Geometry EPSG:4326 `[lon, lat]`; distances in metres, integers; coordinates rounded to 6 decimals (5 in `places.json`).
- Honest data (design > Honest filters): a tag is only ever set from explicit evidence; a missing tag never means "no". No tag means "we don't know".
- Every derived tag, POI and sight records its source so the app can show it ("mapped in OpenStreetMap 80 m from the route").
- Names are kept as OSM writes them. Licences: OSM ODbL; CAPAD CC BY 4.0; Wikidata CC0; the boundary source's licence recorded in SPEC.
- `pnpm test`, `pnpm typecheck`, `pnpm lint` pass; the nightly workflow still opens one data PR covering every changed data file.
- No new running costs: the pipeline runs on the existing free GitHub Action.

## Thresholds (recorded in SPEC > Open data sources > Models in use, Task 7)

- POIs and point features: within **200 m** of the route.
- Top sights: named, within **300 m** of the route, at most **6** per trail, nearest first after peaks and waterfalls.
- Forest: at least **30%** of route samples (every 100 m) inside a mapped wood or forest.
- Lake, beach: a route sample within **200 m** of the area (inside it, or near one of its vertices).
- Kid-friendly playground: within **300 m** of the start.
- Surface classes: **sealed** (asphalt, concrete, paved, paving_stones, sett, wood, metal, boardwalk-like), **gravel** (gravel, fine_gravel, compacted, pebblestone), **dirt** (dirt, earth, ground, grass, mud, sand, unpaved, rock), **unknown** (no tag or any other value).

## Review Focus

1. A route whose ways carry no surface tag at all: the breakdown must be 100% unknown, never "dirt" by default → Task 1 test `all-unknown route`.
2. A route where one way says `dog=no` and others say `dog=yes`: it must be "not allowed (on part of the route)", never "allowed" → Task 1 test `mixed dog tags`.
3. A trail that crosses two fire weather districts: both must be stored so the app shows the worse rating → Task 2 test `crosses a district border`.
4. An OSM name with commas, `%` or non-ASCII (e.g. "Mount Kosciuszko (Kunama Namadgi)"): parsing must keep it whole → Task 3 test on `geojsonseq` feature parsing with such a name.
5. A Wikidata item with no English description, or a failed Wikidata call in CI: the sight stays without a description and the build does not fail → Task 4 tests `no en description`, `fetch fails`.

---

### Task 1: Surface per way and route-tag suitability (in `trails.ts`)

**Files:**
- Create: `packages/core/src/surface.ts`, `packages/core/src/suitability.ts`
- Create: `packages/core/test/surface.test.ts`, `packages/core/test/suitability.test.ts`
- Modify: `packages/core/src/trail.ts` (schema), `packages/core/src/index.ts` (exports), `infra/pipelines/trails.ts` (parse way tags, build runs and tags)

**Interfaces:**
- Produces in `surface.ts`:
  - `type SurfaceKind = "sealed" | "gravel" | "dirt" | "unknown"`
  - `surfaceKind(osm?: string): SurfaceKind`
  - `surfaceRuns(lines: Position[][], kindOf: (a: Position, b: Position) => SurfaceKind): SurfaceRun[]` where `type SurfaceRun = [kind: SurfaceKind, fromM: number, toM: number]`, distances cumulative across `lines` in order, adjacent equal kinds merged, integers, last `toM` = rounded total length.
  - `surfaceBreakdown(runs: SurfaceRun[]): Record<SurfaceKind, number>` (metres per kind, all four keys present).
- Produces in `suitability.ts`:
  - `type TrailTag = { tag: TagKind; evidence: Evidence }`
  - `type TagKind = "views" | "waterfall" | "lake" | "river" | "beach" | "forest" | "historic" | "cave" | "dogs-allowed" | "dogs-leashed" | "dogs-not-allowed" | "kid-friendly" | "wheelchair"`
  - `type Evidence = { kind: "route-tag"; key: string; value: string; part?: true } | { kind: "nearby"; feature: string; distM: number; atM: number; osm: string } | { kind: "inside"; feature: string; share: number }` (`osm` like `"n123"`, `"w45"`; `part` when the tag is on some ways only; `share` 0–1 rounded to 2 places)
  - `routeTagTags(relation: Record<string, string>, ways: Record<string, string>[]): TrailTag[]`
- Produces in `trail.ts`: optional `surface: SurfaceRun[]` and `tags: TrailTag[]` on `trailSchema` (Zod schemas `surfaceRunSchema`, `trailTagSchema` exported).

- [ ] **Step 1: Write the failing tests.**
  - `surfaceKind`: `"asphalt"→sealed`, `"wood"→sealed`, `"fine_gravel"→gravel`, `"compacted"→gravel`, `"ground"→dirt`, `"unpaved"→dirt`, `undefined→unknown`, `"paving_stones;gravel"→unknown` (multi-values are unknown), `"ASPHALT"→sealed`.
  - `surfaceRuns`: two straight lines of 100 m and 50 m where the first half of line 1 is sealed and the rest dirt → `[["sealed",0,50],["dirt",50,150]]`; **all-unknown route** → one run `["unknown",0,150]`.
  - `surfaceBreakdown` sums to the total and always has the four keys.
  - `routeTagTags`:
    - relation `dog=leashed` → `[{tag:"dogs-leashed", evidence:{kind:"route-tag",key:"dog",value:"leashed"}}]`
    - **mixed dog tags**: no relation tag, ways `[{dog:"yes"},{dog:"no"},{}]` → `dogs-not-allowed` with `part: true`
    - ways all `dog=yes` → `dogs-allowed`, no `part`; ways `[{dog:"yes"},{}]` → no dog tag (not every way says so)
    - relation `wheelchair=yes` → `wheelchair`; `wheelchair=limited` → nothing
    - relation `stroller=yes` or `wheelchair=yes` → also `kid-friendly` with that evidence
    - no tags → `[]`
- [ ] **Step 2:** `pnpm --filter @trailaroo/core test`. Expected: FAIL (modules missing).
- [ ] **Step 3: Implement** `surface.ts` and `suitability.ts`. Way rule for dogs: relation tag wins; else any way `no` → `dogs-not-allowed` `part: true`; else if every way has `yes`/`leashed` → `dogs-leashed` if any is leashed, else `dogs-allowed`. Wheelchair: relation `yes`, or every way `yes`. Add the schemas to `trail.ts`.
- [ ] **Step 4: Wire into `trails.ts`.** Parse way tags from OPL (`T` field, existing `parseTags`) into `wayTags: Map<number, Record<string,string>>`. Per relation, build a lookup from each consecutive node pair (key `"x,y|x,y"`, both directions) to `surfaceKind(way.surface ?? tags.surface)`, then call `surfaceRuns` on the **full-resolution** stitched `lines` before `simplify` (so runs line up with `lengthM`). Store `surface` and `tags: routeTagTags(tags, memberWayTags)` (omit `tags` when empty).
- [ ] **Step 5:** `pnpm --filter @trailaroo/core test && pnpm typecheck`. Expected: PASS.
- [ ] **Step 6:** Commit: `feat(core): surface along the route and route-tag suitability from OSM`.

### Task 2: Fire weather districts per trail

**Files:**
- Create: `packages/core/src/fire.ts`, `packages/core/test/fire.test.ts`, `infra/pipelines/fire-districts.ts`
- Modify: `packages/core/src/trail.ts`, `packages/core/src/index.ts`, `docs/SPEC.md` (Open data sources row)

**Interfaces:**
- Produces in `fire.ts`:
  - `FIRE_DISTRICTS: readonly string[]`: the district names exactly as the NSW RFS `fdrToban.xml` feed writes them, plus `"ACT"` (ESA rates the whole territory as one area). Plan 5's worker matches on these strings.
  - `districtsFor(samples: Position[], districts: { name: string; polygons: Position[][][] }[]): string[]` (every district any sample falls in, sorted, unique).
- Produces in `trail.ts`: optional `fireDistricts: z.array(z.enum(FIRE_DISTRICTS)).min(1)`.

- [ ] **Step 1: Confirm the sources (no download yet).** Read the RFS feed `https://www.rfs.nsw.gov.au/feeds/fdrToban.xml` (one small request) for the district names and the feed's licence (data.gov.au lists CC BY 3.0 AU). Find the boundary polygons for those districts and their licence. Candidates, in order: an NSW RFS fire danger rating areas layer on data.nsw.gov.au or the RFS ArcGIS server; the Bureau of Meteorology "Fire Weather Forecast Districts" spatial product. The names must match the feed, or a name map goes in `fire.ts` with a test. **Stop and ask the user** with the source, URL, size and licence before downloading. If no source with a usable licence exists, stop and report: the fallback (deriving the district from the RFS local-government-area table) is a design change.
- [ ] **Step 2: Write the failing tests:** a sample inside one square district → `["A"]`; **crosses a district border** (samples in A and B) → `["A","B"]`; outside every district → `[]`; and `FIRE_DISTRICTS` includes `"ACT"` and `"Greater Sydney Region"`.
- [ ] **Step 3:** `pnpm --filter @trailaroo/core test`. Expected: FAIL.
- [ ] **Step 4: Implement** `fire.ts` and `fire-districts.ts`: load the boundary file from `.data/fire-districts/` (Zod-parsed, bbox prefilter like `parks.ts`), sample each trail every 100 m (`sampleLine`), set `fireDistricts`. A trail that starts in the ACT (state border from `.data/states.geojson`, as in `trails.ts`) gets `"ACT"` for those samples if the file doesn't cover the ACT. Fail the run if a boundary name isn't in `FIRE_DISTRICTS`, and log the count of trails with no district (expected 0).
- [ ] **Step 5:** `pnpm --filter @trailaroo/core test && pnpm typecheck`. Expected: PASS. Add the source row to SPEC > Open data sources with its URL, licence and attribution text.
- [ ] **Step 6:** Commit: `feat(data): fire weather districts on every trail`.

### Task 3: Points of interest, nearby features and area features

**Files:**
- Create: `packages/core/src/features.ts`, `packages/core/test/features.test.ts`, `infra/pipelines/trail-features.ts`
- Modify: `packages/core/src/geo.ts` (+ `packages/core/test/geo.test.ts`), `packages/core/src/trail.ts`, `packages/core/src/index.ts`

**Interfaces:**
- Produces in `geo.ts`: `nearestOnLines(p: Position, lines: Position[][]): { distM: number; atM: number }` (perpendicular distance to the closest segment and the distance along the route to that point, both rounded to whole metres).
- Produces in `features.ts`:
  - `type PoiKind = "water" | "toilets" | "parking" | "shelter" | "viewpoint"`
  - `poiKind(tags: Record<string,string>): PoiKind | undefined` (`amenity=drinking_water` or `man_made=water_tap` → water; `amenity=toilets`; `amenity=parking`; `amenity=shelter`; `tourism=viewpoint`)
  - `type SightKind = "peak" | "waterfall" | "viewpoint" | "historic" | "cave"`
  - `sightKind(tags): SightKind | undefined` (`natural=peak`; `waterway=waterfall` or `natural=waterfall`; `tourism=viewpoint`; any `historic=*` except `boundary_stone`/`milestone`; `natural=cave_entrance`). Sights must have a `name`.
  - `featureTag(tags): Extract<TagKind, "views"|"waterfall"|"river"|"historic"|"cave"|"lake"|"beach"|"forest"> | undefined` (`waterway=river` → river; `natural=water` with `water=lake|reservoir` → lake; `natural=beach` → beach; `natural=wood` or `landuse=forest` → forest; viewpoint → views; plus the sight kinds that are tags)
  - `type Poi = { kind: PoiKind; at: Position; atM: number; name?: string; osm: string }`, `type Sight = { kind: SightKind; name: string; at: Position; distM: number; atM: number; osm: string; wikidata?: string; description?: string }`
  - `pickSights(candidates: Sight[]): Sight[]` (within 300 m; peaks and waterfalls first, then by `distM`; max 6; one per name).
  - `type MappedFeature = { tags: Record<string,string>; osm: string; geometry: Position | Position[][] | Position[][][] }` (point, line(s), or polygon rings)
  - `nearbyTags(lines: Position[][], start: Position, features: MappedFeature[]): TrailTag[]` (one entry per tag, nearest evidence; applies every rule in Thresholds, including the playground near the start → `kid-friendly`)
  - `mergeTags(routeTags: TrailTag[], nearby: TrailTag[]): TrailTag[]` (one per tag; route-tag evidence wins; ignores non-route-tag entries in `routeTags`, so re-running the step gives the same result)
- Produces in `trail.ts`: optional `pois: Poi[]`, `sights: Sight[]` (Zod), and `tags` from Task 1 extended with `nearby`/`inside` evidence and `kid-friendly` from a playground within 300 m of the start.

- [ ] **Step 1: Write the failing tests.**
  - `nearestOnLines`: a point 100 m north of the middle of a 1 km east-west line → `{ distM: 100, atM: 500 }` (±1); across two lines, `atM` counts the first line's length.
  - `poiKind`, `sightKind`, `featureTag` table tests with the mappings above; an unnamed peak has no sight but `historic=memorial` named "Anzac Memorial" does; `historic=milestone` → undefined.
  - `nearbyTags` on a 1 km east-west line: a waterfall node 80 m off at 300 m → `waterfall` `{kind:"nearby", distM:80, atM:300}`; a waterfall 250 m off → nothing; a wood polygon covering the first 400 m → `forest` `{kind:"inside", share:0.4}`, covering 200 m → nothing; a lake polygon 150 m off → `lake`; a playground 250 m from the start → `kid-friendly`, 250 m from the far end only → nothing.
  - `mergeTags`: a route-tag `dogs-allowed` and nothing nearby → kept; the same tag from both → the route-tag one.
  - `pickSights`: 8 candidates → 6, peak at 250 m ranks above viewpoint at 50 m, a 350 m candidate is dropped, duplicate names keep the nearer.
  - Parsing one `geojsonseq` line (osmium writes a leading `\x1e` record separator) whose name is "Mount Kosciuszko (Kunama Namadgi), 2,228 m" keeps the name whole: test the exported `parseFeatureLine(line: string)` in `features.ts` that strips `\x1e` and Zod-parses `{ type: "Feature", id: string, properties: Record<string,string>, geometry: Point | Polygon | MultiPolygon | LineString | MultiLineString }`.
- [ ] **Step 2:** `pnpm --filter @trailaroo/core test`. Expected: FAIL.
- [ ] **Step 3: Implement** `nearestOnLines` (equirectangular projection around the point is accurate enough at 200 m) and `features.ts`.
- [ ] **Step 4: Implement `trail-features.ts`.**
  - Write `.data/trail-boxes.geojson`: one polygon per trail bbox, buffered by 400 m.
  - `osmium extract -p .data/trail-boxes.geojson -s smart .data/act-nsw.osm.pbf -o .data/near-trails.osm.pbf --overwrite`, then `osmium tags-filter` for `n/amenity=drinking_water,toilets,parking,shelter,playground n/man_made=water_tap n/tourism=viewpoint n/natural=peak,waterfall,cave_entrance n/waterway=waterfall nw/historic nwr/amenity=parking nwr/leisure=playground w/waterway=river nwr/natural=water,beach,wood nwr/landuse=forest`, then `osmium export -f geojsonseq --add-unique-id=type_id` (ids like `n123`).
  - Stream the lines (`readline`, as in `parks.ts`); point POIs and sights use the node; area POIs (parking) use the vertex average; rivers and areas keep their geometry with a bbox for prefiltering.
  - Per trail, against the stored display `lines` (simplified to 4 m, close enough at 200 m) and only the features whose bbox meets the trail's buffered bbox: POIs within 200 m sorted by `atM`; sights via `pickSights`; `tags = mergeTags(trail.tags ?? [], nearbyTags(lines, trail.start, features))`.
  - Log counts per tag and the run time.
- [ ] **Step 5:** `pnpm --filter @trailaroo/core test && pnpm typecheck`. Expected: PASS.
- [ ] **Step 6:** Commit: `feat(data): points of interest, top sights and feature tags with evidence`.

### Task 4: Wikidata descriptions for top sights

**Files:**
- Create: `infra/pipelines/wikidata.ts`, `packages/core/test/wikidata.test.ts` (tests the pure parser, exported from the step)
- Modify: `infra/pipelines/trail-features.ts` (keep the `wikidata` tag on sights)

**Interfaces:**
- Consumes: `Sight.wikidata` from Task 3.
- Produces: `descriptionsFrom(body: unknown): Map<string, string>` (Q-id → English description, trimmed, first letter capitalised, max 160 chars) exported from `wikidata.ts`; the step fills `Sight.description` and caches results in `.data/wikidata.json` (`{ [qid]: string | null }`, null = checked, none).

- [ ] **Step 1: Write the failing tests** for `descriptionsFrom`: a `wbgetentities` body with two entities → both mapped; **no en description** → id absent; a `missing` entity → absent; a body that fails the Zod schema → throws.
- [ ] **Step 2:** Run. Expected: FAIL.
- [ ] **Step 3: Implement** `wikidata.ts`: collect Q-ids not in the cache, call `action=wbgetentities&ids=<50 at a time>&props=descriptions&languages=en&format=json` with the photo step's User-Agent, 600 ms delay and backoff. **Fetch fails** (network, 5xx after retries): log a warning, leave those sights without a description, don't write them to the cache, exit 0. Then write descriptions into `trails.json`.
- [ ] **Step 4:** Run the tests. Expected: PASS.
- [ ] **Step 5:** Commit: `feat(data): Wikidata descriptions for top sights`.

### Task 5: Place list for unified search

**Files:**
- Create: `packages/core/src/places.ts`, `packages/core/test/places.test.ts`, `infra/pipelines/places.ts`, `infra/pipelines/capad.ts`, `packages/core/data/places.json`
- Modify: `infra/pipelines/parks.ts` (import `loadParks` from `capad.ts`, no behaviour change), `packages/core/package.json` (export `./places`)

**Interfaces:**
- Produces in `places.ts`:
  - `type PlaceKind = "place" | "park" | "peak" | "lake" | "waterfall" | "lookout"`
  - `placeFileSchema`: `{ builtAt: iso date, licence: "ODbL-1.0", places: [name, kind, lon, lat, bbox?][] }` (tuples keep the file small; `bbox` only for parks).
  - `placeKind(tags): PlaceKind | undefined` (`place=city|town|suburb|village` → place; `natural=peak` → peak; `natural=water` + `water=lake|reservoir` → lake; waterfall; `tourism=viewpoint` → lookout). Parks come from CAPAD with the same `parkName()` as trails, so a picked park matches `trail.park` exactly.
- Produces: `packages/core/data/places.json`, imported only by plan 3's lazy route (never by first-load code).

- [ ] **Step 1: Write the failing tests:** `placeKind` table; `placeFileSchema` accepts a park tuple with a bbox and a peak tuple without; the committed `places.json` parses, has no duplicate `name+kind` within 1 km, includes `["Canberra","place",…]` and `"Namadgi National Park"` as a park.
- [ ] **Step 2:** Run. Expected: FAIL.
- [ ] **Step 3: Implement** `capad.ts` (move `loadParks` and its schema out of `parks.ts`), `places.ts` (core) and the pipeline step: `osmium tags-filter` on `.data/act-nsw.osm.pbf` for named `n/place=city,town,suburb,village nw/natural=peak,water,waterfall n/waterway=waterfall n/tourism=viewpoint`, export `geojsonseq`, keep features inside the region's state borders, add CAPAD parks (centre and bbox), round to 5 decimals, sort by kind then name.
- [ ] **Step 4: Check the size.** Print the raw and gzip size. Target: gzip ≤ 200 KB. If over, drop in this order until it fits, and record the rule in SPEC: unnamed-feature leftovers, lakes under 1 ha (vertex-area estimate), peaks without `ele`.
- [ ] **Step 5:** Run the tests. Expected: PASS. Commit: `feat(data): place list for unified search (places, parks, peaks, lakes, waterfalls, lookouts)`.

### Task 6: Photo coordinates

**Files:**
- Modify: `packages/core/src/trail.ts` (`trailPhotoSchema`), `infra/pipelines/trail-photos.ts` (`attribution` / `applyPicks`), `packages/core/test/photos.test.ts`

**Interfaces:**
- Produces: `trailPhotoSchema.at: position` (required; every candidate came from Commons geosearch, so every pick has one; `trail-photos.json` is empty today, so nothing to backfill).

- [ ] **Step 1: Write the failing test:** the `photo` fixture without `at` fails `trailPhotosSchema`; with `at: [149.1, -35.3]` it passes.
- [ ] **Step 2:** Run. Expected: FAIL.
- [ ] **Step 3: Implement:** in `applyPicks`, read `GPSLatitude` and `GPSLongitude` from the imageinfo `extmetadata` already fetched (no new request) and store `at` rounded to 6 decimals; throw `"<title> has no coordinates on Commons"` if missing.
- [ ] **Step 4:** Run. Expected: PASS. Commit: `feat(data): store each trail photo's position for map pins`.

### Task 7: Run the whole pipeline, nightly workflow, SPEC

**Files:**
- Modify: `package.json` (`data:trails` order), `.github/workflows/data-refresh.yml`, `docs/SPEC.md`, `packages/core/data/trails.json`, `packages/core/data/places.json`

- [ ] **Step 1:** `data:trails` becomes `trails.ts && trail-stats.ts && parks.ts && fire-districts.ts && trail-features.ts && wikidata.ts && places.ts`.
- [ ] **Step 2:** Link the main checkout's `.data` into the worktree (`ln -s ../../../.data .data` or equivalent; never commit it) and run `pnpm data:trails`. Expected: same trail count as main (375 ± nightly changes), every trail has `surface` and `fireDistricts`, logs show tag counts. Note `trails.json` size before and after; if it grows past 2 MB, report it (it's server-only, but the nightly diff gets harder to read).
- [ ] **Step 3: Spot-check five trails** against openstreetmap.org by eye: Black Mountain Summit Walk, Mount Ainslie, a Blue Mountains walk, a Kosciuszko walk, one MTB trail. Each POI, sight and tag must be real; note any wrong ones and fix the rule, not the data.
- [ ] **Step 4: Workflow:** cache `.data/fire-districts` (download only when not cached, like CAPAD) and `.data/wikidata.json` (rolling key, like terrain); add `packages/core/data/places.json` to `add-paths` and the "No trail changes" comparison; list "Places: before → after" in the PR body.
- [ ] **Step 5: SPEC:** add the Thresholds above under Models in use; add the fire-district and Wikidata rows to the source table; record in Decisions made: "Place list (27 Nov 2026): built-in list, not Photon" (from the design) and "Wildflowers and wildlife: no OSM evidence exists, so these chips match nothing until community tags arrive in M3". Note that "newest" sorts by the UUIDv7 timestamp of each trail's id (issued when first seen), so no new field is needed.
- [ ] **Step 6:** `pnpm lint && pnpm typecheck && pnpm test && pnpm build`. Expected: all PASS. Commit: `feat(data): run the new steps nightly; record thresholds and sources in SPEC`.

### Task 8: Reviews and PR

- [ ] **Step 1:** Run code-simplifier on the changed code, then `/code-review`. Fix what's real; note the rest.
- [ ] **Step 2:** Ask the user, then push and open the PR: what each trail now carries, the spot-check results, file sizes, "No new running costs".
- [ ] **Step 3:** Wait for CI green, comment `@coderabbitai review`, fix findings. Ask before merging.
