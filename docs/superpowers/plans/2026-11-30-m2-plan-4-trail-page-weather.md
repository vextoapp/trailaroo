# M2 plan 4: Trail page and weather. Implementation plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** The trail page shows everything we can know without accounts, recordings or offline storage: a photo carousel, a description written from map data with how to get there, a richer map (direction arrows, start, POIs, photo pins, steepness and surface colouring), a steepness-coloured profile with max grade, a surface breakdown, top sights, tags with their evidence, share, directions, GPX and KML exports, "suggest an edit", nearby and similar trails, and a weather panel with computed conditions. Explore cards get the same photo carousel.

**Architecture:** Everything derivable from the trail data is computed on the server in pure, tested `packages/core` functions and rendered as static HTML, so it costs no first-load JS. New trail-page strings live in a second message catalogue that only server code and lazy chunks import, because the main catalogue ships to every page. Weather is fetched in the browser from our own `/weather/<cell>` route, which calls Open-Meteo server-side for the 0.1° grid cell of the trail start (never the visitor's position), keeps an in-memory one-hour cache per cell, and only accepts cells that hold a trail start. The weather panel and its computed conditions load with `next/dynamic` when the section scrolls near the viewport. Map extras live in the already-lazy MapLibre chunk.

**Tech Stack:** Next.js 16.4 App Router (route handlers: not cached by default; `force-static` + `generateStaticParams` for exports, checked in Context7), React 19.3, TypeScript strict, Zod 4, MapLibre GL JS 5.24 (`symbol-placement: "line"` with the sprite's `arrow` icon), Open-Meteo `/v1/forecast` (`timeformat=unixtime`, `timezone=auto`, `past_days=3`, checked in Context7), Serwist `NetworkFirst`, Vitest, Playwright + axe. No new packages.

**Spec:** `docs/superpowers/specs/2026-11-27-m2-explore-trail-pages-design.md` > What M2 builds > Trail page, and Suggested order steps 6 and 7; the card carousel from > Explore > Result cards (moved here by plan 3). `docs/SPEC.md` > Feature inventory > 2. Trail page. Mock-ups: `docs/mockups/trail.html`, `docs/mockups/explore.html`.

## Global Constraints

- One PR from branch `claude/infallible-pascal-3bee44`. Ask before pushing and before merging. No downloads, no Railway or Cloudflare changes.
- First-load JS on the trail page stays under **200 KB** (excluding MapLibre). It is 195 KB now (`docs/perf/2026-11-28-m2-baseline.md`, "After M2 plan 3"), so this PR has about **5 KB**. Explore is at 191 KB. Measure after every task that touches a client component; if a task pushes either page over, stop and report.
- The browser never calls Open-Meteo or any other third party for data. Weather goes browser → our `/weather/<cell>` → Open-Meteo. The cell comes from the trail start, never from the visitor's location, and the visitor's location is never sent.
- No new paid services. Open-Meteo's free API: non-commercial, fair use, 10,000 calls a day. At most 116 cells × 24 refreshes = 2,784 calls a day. Data CC BY 4.0, credited wherever weather shows.
- Honest data: a tag, surface or sight we don't have is "not mapped" or "not tagged", never "no". Computed conditions are labelled "Computed" with their reason, source and time.
- Every string through i18n; en-AU; app name only from `APP_NAME`; metres and seconds in data, formatted at the edge with `formatDistance`, `formatDuration`, `formatClimb`.
- WCAG 2.2 AA: 44 px targets, visible focus, no autoplay, reduced motion respected. Every map view keeps a text version: the map's `aria-label` points to "Route in words".
- Mock-ups first: Task 1 lands before any app change; any later UI difference goes back into the mock-ups.
- Tests that mock the network use `serviceWorkers: "block"` (page.route can't see requests the service worker answers). Existing e2e tests keep passing unchanged. Don't change offline navigation handling in `sw.ts`.
- e2e fixture trail: `hermitage-foreshore-walk-1459181` (NSW, park, sights with Wikidata descriptions, POIs, tags including `dogs-not-allowed`). Keep the slug in one constant, `apps/web/e2e/fixtures.ts`.

## Scope calls (for review)

- **No trail has photos yet.** `packages/core/data/trail-photos.json` is `{}`, so the header and card carousels, photo pins and the photo credits can't be seen or e2e-tested on real data. **Recommendation:** the maintainer picks photos for 3–5 trails near Canberra with the existing picker (`pnpm data:photos`, then `--apply`), including the fixture trail, and commits the picks before Task 6. If there are no picks by then, the carousels ship checked in the mock-up and with an e2e test that is skipped while no trail has 2+ photos, and the PR says so.
- **Moved to plan 5 (alerts):** the "Safety today" block, fire danger and park alerts. The weather panel leaves a slot for it.
- **Kept out (other milestones):** "Your time" (M4), download for offline (M5), customise route (M6), save, reviews, popular times and community condition reports (M3), FIT export (M4), 3D flyover and photo tour (plan 6).
- **"Getting there"** has no drive times or bus data (we have no routing), so it is the start point and three links: drive, public transport and walk, each opening Google Maps directions (`travelmode=driving|transit|walking`), which hands off to the maps app on phones. The mock-up's dialog with drive times is replaced by these links.
- **Exports use the stored display geometry** (simplified to 4 m), with no elevation per point, since that's what we store. Good enough for any GPS app; noted in the file's `<desc>`.
- **"Out and back"** isn't in our data: a route that doesn't loop is mapped one way. The page says "One way" (as today), never "out and back".
- **Weather cache is in memory** in the web server, not Next's data cache: one Railway instance, a restart only costs a refetch, and it's simple to test. Same-cell requests in flight share one upstream fetch.

## Thresholds (recorded in SPEC > Models in use, Task 11)

- **Steepness:** grade = rise ÷ run over windows of at least 100 m of the 120-point profile (window = `max(1, ceil(100 / stepM))` profile steps). Bands by absolute grade: flat under 5%, moderate 5 to under 10%, steep 10 to under 15%, very steep 15% or more. Max grade is the largest absolute window grade, rounded to a whole percent.
- **Nearby:** starts within 10 km of this trail's start, closest first, up to 4.
- **Similar:** same family, start within 100 km, length within ±30%, climb within ±30% or ±100 m (whichever is wider), not already in Nearby; ranked by `|ln(lenA/lenB)| + |gainA − gainB| / max(gainA, 100)`, up to 4. Trails without stats aren't similar to anything.
- **Weather cell:** `floor(lat × 10)` and `floor(lon × 10)`, id like `-354_1489`, forecast for the cell centre. Server cache 1 hour; on an upstream failure, serve the cached copy up to 6 hours old with its real fetch time.
- **Computed conditions,** checked for today and the next 2 days, earliest day named:
  - wet underfoot: 10 mm or more of rain in the 72 hours before the forecast was fetched;
  - heat: an hourly temperature of 32 °C or more between 9 am and 6 pm;
  - wind: gusts of 50 km/h or more on an exposed trail (a `views` tag, or a `peak` or `viewpoint` sight), or 70 km/h or more on any trail;
  - daylight (today only): "Start by {time} to finish before sunset at {sunset}" from the usual time; after that time, "Starting now, you'd finish after sunset at {sunset}."
  - Hints are hidden, with a note, when the forecast is more than 6 hours old.

## Review Focus

1. A trail with no stats, no surface, no tags, no sights or no POIs (many have some missing): every section either hides or says "not mapped", and nothing throws → Task 6 e2e `a trail with little data still renders` on a trail found by a filter over `trails` in the test.
2. A forged or out-of-region cell (`/weather/0_0`, `/weather/abc`, `/weather/-354_1489x`): 404, and no upstream call, so our server isn't an open weather proxy → Task 9 core tests on `cellCentre` and e2e `unknown weather cells are refused`.
3. Open-Meteo down or slow: the panel says "Weather isn't available right now. Try again later." and the rest of the page is fine; a cached copy under 6 hours old is still served with its own time → Task 9 cache tests (failing fetcher, old copy) and Task 10 e2e with a mocked 502.
4. An old forecast (offline for a day, or a tab left open): days and hours before now are dropped at view time, "Last checked {ago}" is shown, and computed hints are hidden after 6 hours → Task 10 core tests on `forecastView` with `now` 7 hours after `fetchedAt`.
5. A trail in a different time zone (Broken Hill and Lord Howe are in NSW): times show in the trail's zone, not the visitor's → Task 10 core test formats a Broken Hill sunset in `Australia/Broken_Hill`.

---

### Task 1: Mock-up gaps

The trail mock-up already has the carousel, map modes, profile legend, surface, sights, tags, weather and conditions (plan 1). This task makes it match the data and this plan.

**Files:**
- Modify: `docs/mockups/trail.html`, `docs/mockups/explore.html`, `docs/mockups/mockups.css`, `docs/mockups/mockups.js` (carousel only)

- [ ] **Step 1: Carousel.** Change `.carousel .slides` from `transform` to horizontal `overflow-x: auto` with `scroll-snap-type: x mandatory` (swipe works), buttons scroll by one slide, the count and the credit follow the visible slide; `scroll-behavior: smooth` only under `prefers-reduced-motion: no-preference`. Add a card carousel to the first Explore card (3 photos, smaller step buttons, count "1 of 3", no credit on cards).
- [ ] **Step 2: Header and actions.** Route stat "Out and back" → "One way". Under the facts, an actions row: "Share", "Directions", "Export GPX", "Export KML", "Suggest an edit" (OSM). Replace the "Getting there" dialog with three inline links, "Drive", "Public transport", "Walk", and the note "These open directions in your maps app." Remove the vehicle pass sentence (we have no such data).
- [ ] **Step 3: Copy that matches the data.** Description, in the shape Task 4 writes: "A one-way walk of 8.2 km in Tidbinbilla Nature Reserve, climbing 520 m. Mostly dirt. The steepest stretch climbs at up to 14%, around 2.5 km along. It passes Mountain Creek, the granite tors and the summit lookout. The nearest town is Tharwa, 16 km away." Wind hint reason: "Because gusts reach 55 km/h and this trail has open views." Daylight hint: "Start by 4:50 pm to finish before sunset at 8:02 pm, at the usual time." Add the stale-forecast note state `data-set="weather=old"`: "This forecast is from 6:00 am yesterday. Conditions aren't worked out from an old forecast." and the error state `data-set="weather=error"`: "Weather isn't available right now. Try again later."
- [ ] **Step 4:** `node docs/mockups/check.mjs`. Expected: all OK. View at 320 px and 1280 px (`python3 -m http.server 4173 --directory docs/mockups`): swipe and buttons both move the carousel; no sideways page scroll.
- [ ] **Step 5:** Commit: `docs(mockups): trail page and card carousel match plan 4 data`.

### Task 2: A trail-page message catalogue that doesn't ship to every page

**Files:**
- Create: `packages/core/src/messages/en-AU.trail.json`, `packages/core/src/trail-i18n.ts`
- Modify: `packages/core/src/i18n.ts`, `packages/core/package.json` (export `./trail-i18n`), `packages/core/test/format.test.ts` (or a new `i18n.test.ts`)

**Interfaces:**
- Produces in `i18n.ts`: `translator<C extends Record<string, string>>(catalog: C): (key: keyof C & string, vars?: Record<string, string | number>) => string`; `t` becomes `translator(enAU)` with the same behaviour and `MessageKey` type.
- Produces in `trail-i18n.ts`: `tt` = `translator({ ...enAU, ...enAUTrail })` and `type TrailMessageKey`. Only server components, core functions run on the server, and lazy chunks import it. Every new string in this plan goes in `en-AU.trail.json` unless an always-loaded client component needs it.

- [ ] **Step 1: Failing test:** `tt("trail.share")` returns the catalogue text; `tt("trail.back")` (a main-catalogue key) still works; a key in both files fails a test that checks the two catalogues share no keys.
- [ ] **Step 2:** Run `pnpm --filter @trailaroo/core test`. Expected: FAIL.
- [ ] **Step 3:** Implement. Move no existing keys; only new strings go in the trail catalogue. The first-load JS measurement in Tasks 6–8 and 10 is the guard that no always-loaded client component imports it.
- [ ] **Step 4:** `pnpm --filter @trailaroo/core test && pnpm typecheck`. Expected: PASS. Commit: `feat(core): second message catalogue for trail-page strings, kept out of first-load JS`.

### Task 3: Steepness and coloured runs on the map line (core)

**Files:**
- Create: `packages/core/src/steepness.ts`, `packages/core/test/steepness.test.ts`
- Modify: `packages/core/src/index.ts`, `packages/core/src/geo.ts` (add `runsOnLines`)

**Interfaces:**
- Consumes: `TrailStats.profile`, `SurfaceRun`, `lineLengthM`.
- Produces:
  - `type Steepness = "flat" | "moderate" | "steep" | "very-steep"`; `steepness(gradePct: number): Steepness` (absolute value, bands from Thresholds)
  - `windowGrades(profile: number[], lengthM: number): { fromM: number; toM: number; gradePct: number }[]` (one per window, covering the whole length)
  - `maxGradePct(profile: number[], lengthM: number): number`
  - `steepRuns(profile: number[], lengthM: number): [Steepness, number, number][]` (adjacent equal bands merged; same shape as `SurfaceRun`)
  - `runsOnLines<K extends string>(lines: Position[][], runs: [K, number, number][], totalM: number): { kind: K; line: Position[] }[]` in `geo.ts`: maps metres along the full route to the display lines by fraction of length, splitting segments at run boundaries.

- [ ] **Step 1: Failing tests:** `steepness(4.9)` → flat, `(-5)` → moderate, `(10)` → steep, `(15)` → very-steep. A 120-point profile rising 0→100 m evenly over 1,000 m: every window grade 10, `maxGradePct` 10, `steepRuns` one run `["steep", 0, 1000]`. A 1,190 m profile (10 m steps) uses windows of 10 steps (100 m). A profile flat then 20% then flat gives three runs. `runsOnLines` on one straight 1 km line with runs `[a,0,300],[b,300,1000]` returns two lines meeting at 30%; across two lines, a run spanning the gap is split into one piece per line; output lengths sum to the input length (±1 m).
- [ ] **Step 2:** Run. Expected: FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** `pnpm --filter @trailaroo/core test && pnpm typecheck`. Expected: PASS. Commit: `feat(core): steepness bands, max grade and runs mapped onto the route line`.

### Task 4: Trail text: description, route in words, tag evidence (core)

**Files:**
- Create: `packages/core/src/trail-text.ts`, `packages/core/test/trail-text.test.ts`
- Modify: `packages/core/src/messages/en-AU.trail.json`, `packages/core/package.json` (export `./trail-text`, server-only use)

**Interfaces:**
- Consumes: `tt` (Task 2), `steepRuns`, `windowGrades` (Task 3), `surfaceBreakdown`, `Trail`, `Place`, `TrailTag`, `Poi`, `Sight`.
- Produces:
  - `nearestTown(start: Position, places: readonly Place[]): { name: string; distM: number } | undefined` (kind `"place"` only, within 50 km)
  - `describeTrail(trail: Trail, town?: { name: string; distM: number }): string`. Sentences, each only when its data exists: route type, family, length, park, climb; "Mostly {surface}." when one class is 50% or more of the length and isn't unknown; the steepest stretch when max grade ≥ 10% ("The steepest stretch climbs at up to {g}%, around {d} along."); up to 3 sights by `atM`; the nearest town.
  - `routeInWords(trail: Trail): string[]`: "Start: {lat}, {lon}" then POIs and sights merged in `atM` order ("{Kind} at {d}", with the name when mapped), then steep and very steep stretches ("Steep from {a} to {b}, up to {g}%"), then the end ("Back at the start" for loops, else "End of the mapped route at {length}").
  - `evidenceText(tag: TrailTag, lengthM: number): string`: `route-tag` → "Tagged on the route in OpenStreetMap" (or "…on part of the route" when `part`); `nearby` → "Mapped in OpenStreetMap {distM} from the route, at {atM}"; `inside` → "The route passes through mapped {feature} for {share × lengthM}".
  - `untaggedNote(tags: TrailTag[]): string | undefined`: names whichever of dogs, kid-friendly and wheelchair have no tag: "{list} aren't tagged for this trail, so we don't say either way."

- [ ] **Step 1: Failing tests,** using a hand-built `Trail` fixture (not the data file):
  - `describeTrail` for a loop with 60% gravel, max grade 12%, two sights and a town gives the five sentences in order; with no stats, surface, sights or town it's one sentence ("A walk of 2.4 km.") and has no "undefined" or "{".
  - `nearestTown` ignores parks and peaks and anything over 50 km.
  - `routeInWords` puts a sight at 200 m before a POI at 300 m; a loop ends "Back at the start"; a one-way route ends "End of the mapped route at {length}".
  - `evidenceText` for each evidence kind, with `part`; `untaggedNote` with only a dog tag → "Kid-friendly and wheelchair access aren't tagged for this trail, so we don't say either way."; with all three tagged → `undefined`.
- [ ] **Step 2:** Run. Expected: FAIL. **Step 3:** Implement. **Step 4:** Run tests and typecheck. Expected: PASS.
- [ ] **Step 5:** Commit: `feat(core): trail description, route in words and tag evidence written from map data`.

### Task 5: Nearby, similar, GPX and KML (core and routes)

**Files:**
- Create: `packages/core/src/related.ts`, `packages/core/src/exports.ts`, `packages/core/test/related.test.ts`, `packages/core/test/exports.test.ts`, `apps/web/app/(app)/trails/[slug]/route.gpx/route.ts`, `apps/web/app/(app)/trails/[slug]/route.kml/route.ts`
- Modify: `packages/core/src/index.ts`

**Interfaces:**
- Produces:
  - `nearbyTrails(trail: Trail, all: readonly Trail[]): Trail[]` and `similarTrails(trail: Trail, all: readonly Trail[], exclude: readonly Trail[]): Trail[]` (rules in Thresholds)
  - `toGpx(trail: Trail, opts: { url: string; appName: string }): string` (GPX 1.1, `creator` = app name, `<metadata>` with name, link, `<copyright author="OpenStreetMap contributors">` and ODbL licence URL, `<desc>` "Simplified display geometry from OpenStreetMap; no elevation per point.", a start `<wpt>`, one `<trk>` with one `<trkseg>` per line, coordinates to 6 decimals)
  - `toKml(trail: Trail, opts: { url: string; appName: string }): string` (KML 2.2, one `Placemark` with a `MultiGeometry` of `LineString`s, the start as a second `Placemark`, the same credit in `<description>`)
  - `xmlEscape(s: string): string`
  - Routes: `GET /trails/<slug>/route.gpx` (`application/gpx+xml`) and `/route.kml` (`application/vnd.google-earth.kml+xml`), `dynamic = "force-static"`, `generateStaticParams` from `trails`, `Content-Disposition: attachment; filename="<slug>.gpx"`.

- [ ] **Step 1: Failing tests:** `nearbyTrails` keeps 9 km and drops 11 km, closest first, never the trail itself, at most 4. `similarTrails` keeps same family ±30% length and climb, drops the other family, drops one in `exclude`, drops one 150 km away, and treats climbs 40 m vs 120 m as similar (the 100 m floor). `toGpx` for a trail named `Tom & Jerry's <Loop>` escapes the name, has two `<trkseg>` for two lines, and parses with `DOMParser`-free checks (regex counts of `<trkpt`, matching the input vertex count). `toKml` has `<coordinates>` as `lon,lat` pairs.
- [ ] **Step 2:** Run. Expected: FAIL. **Step 3:** Implement. **Step 4:** Run tests and typecheck. Expected: PASS.
- [ ] **Step 5:** `pnpm build`, then `curl -sI localhost:3200/trails/hermitage-foreshore-walk-1459181/route.gpx` on `pnpm start`. Expected: 200, the content type and the attachment filename.
- [ ] **Step 6:** Commit: `feat: nearby and similar trails; GPX and KML exports`.

### Task 6: Trail page content (server-rendered)

**Files:**
- Create: `apps/web/components/photo-carousel.tsx` (client, small), `apps/web/components/share-button.tsx` (client, small), `apps/web/components/trail/sights.tsx`, `apps/web/components/trail/tags.tsx`, `apps/web/components/trail/related.tsx`, `apps/web/e2e/trail.spec.ts`, `apps/web/e2e/fixtures.ts`
- Modify: `apps/web/app/(app)/trails/[slug]/page.tsx`, `apps/web/app/globals.css`, `packages/core/src/messages/en-AU.trail.json` (and `en-AU.json` only for strings in the two client components)

**Interfaces:**
- Consumes: Tasks 2–5; `getTrailPhotos`, `asPhoto`, `PhotoCredit`, `TrailCard`.
- Produces: `PhotoCarousel({ photos, label, priority }: { photos: Photo[]; label: string; priority?: boolean })`, reused by Task 8. Region `role="region"` with `aria-roledescription="carousel"` and `aria-label` "Photos of {trail}"; slides labelled "{n} of {total}"; "Previous photo of {trail}" and "Next photo of {trail}" buttons, disabled at the ends; the visible slide's credit; no autoplay. One photo renders as today; none renders `TrailCover`.
- Produces: `ShareButton({ title, url })`: `navigator.share` when present, else copies the link and announces "Link copied" in a polite live region.

- [ ] **Step 1: Failing e2e tests** in `trail.spec.ts` (fixture trail unless stated):
  - `description is written from map data`: the "About this trail" section contains the Task 4 description and "Written from map data".
  - `getting there`: links "Drive", "Public transport", "Walk" have `travelmode=driving|transit|walking` and the start coordinates.
  - `top sights with sources`: "Top sights" lists "Steele Point Cottage" with "at" a distance, and a sight with a Wikidata description says "Description from Wikidata, CC0".
  - `tags say where they came from`: "What it's like" shows "No dogs" with "Tagged on the route in OpenStreetMap", and the untagged note for kid-friendly and wheelchair.
  - `exports and edit link`: "Export GPX" and "Export KML" link to `route.gpx` and `route.kml`; "Suggest an edit" links to `openstreetmap.org/edit?relation=1459181`.
  - `share copies the link when Web Share is missing`: with `navigator.share` deleted by `addInitScript` and clipboard permission granted, clicking "Share" shows "Link copied".
  - `nearby and similar`: "Nearby trails" shows; each section has 1 to 4 cards or is absent, and none links to the page's own trail.
  - `a trail with little data still renders`: pick, in the test, a trail from `trails` with no `sights`, `tags` or `stats`; the page has an h1, no "undefined", and hides those sections.
  - `photo carousel` (skipped while no trail has 2+ photos, see Scope calls): Next moves the count to "2 of N" and changes the credit; Previous is disabled on the first photo.
  - axe has no serious violations on the fixture trail, phone and desktop.
- [ ] **Step 2:** `pnpm --filter @trailaroo/web e2e trail`. Expected: new tests FAIL.
- [ ] **Step 3: Implement** the page in the mock-up's order: carousel header, h1, park, facts (length, climb, usual time, difficulty, route type), actions row (Share, Directions, Export GPX, Export KML, Suggest an edit), About this trail (description, "Written from map data", Getting there), the route section (Task 7 fills it), Top sights, What it's like, Weather slot (Task 10), Nearby trails, Similar trails, About this data. Nearby and similar use `TrailCard`. Top sights link each name to its OSM feature and the Wikidata credit to the item. Keep the JSON-LD; add `image` from the first photo when there is one.
- [ ] **Step 4:** Run e2e (both projects), `pnpm typecheck && pnpm lint`. Expected: PASS, including `seo.spec.ts` and `offline.spec.ts`.
- [ ] **Step 5:** Measure first-load JS on the fixture trail with the baseline doc's method. Expected: under 200 KB (the two client components should add about 1.5 KB).
- [ ] **Step 6:** Commit: `feat(web): trail page description, getting there, sights, tags, exports, share, nearby and similar`.

### Task 7: Richer map, steepness profile and surface breakdown

**Files:**
- Modify: `apps/web/components/trail-map.tsx`, `apps/web/components/elevation-profile.tsx`, `apps/web/app/(app)/trails/[slug]/page.tsx`, `apps/web/app/globals.css`, messages
- Create: `apps/web/components/trail/surface-breakdown.tsx` (server)
- Test: `apps/web/e2e/trail.spec.ts`

**Interfaces:**
- Consumes: `steepRuns`, `windowGrades`, `maxGradePct`, `runsOnLines` (Task 3), `routeInWords` (Task 4), `surfaceBreakdown`.
- Changes `TrailMap`'s `mode: "one"` props to add `{ start: Position; pois: Poi[]; photos: { at: Position; title: string }[]; colour: { steepness: { kind: Steepness; line: Position[] }[]; surface: { kind: SurfaceKind; line: Position[] }[] } }`, all computed on the server in `page.tsx`.
- `ElevationProfile` gains `grades: { fromM: number; toM: number; gradePct: number }[]` and `maxGradePct: number` props (computed on the server, so the client doesn't import Task 3).

- [ ] **Step 1: Failing e2e tests** (desktop):
  - `map modes`: the map card has a "Plain", "Steepness", "Surface" radio group; choosing "Surface" sets `data-colour="surface"` on the map container and shows a legend with the four classes; the choice isn't stored.
  - `map extras`: the map container's `data-poi-count` equals the trail's POI count and `data-arrows="on"`.
  - `route in words`: a "Route in words" `<details>` lists "Start:" first and every POI kind present; the map's `aria-label` mentions it.
  - `steepness profile`: the profile shows "Max grade {n}%", the legend lists the four bands, and the profile table has a "Grade" column.
  - `surface breakdown`: lists Sealed, Gravel, Dirt, Unknown with distance and percent summing to 100% (±1), and the note "From the surface tag on each OpenStreetMap path. "Unknown" means it isn't tagged."; hidden for a trail with no `surface`.
- [ ] **Step 2:** Run. Expected: FAIL.
- [ ] **Step 3: Map** (`mode: "one"`): sources `start` (circle with the route colour and a white ring), `pois` (circle coloured per kind from CSS tokens, plus the sprite's `drinking_water` and `toilets` icons where they exist), `photos` (camera-coloured circles; none while there are no photos), `colour-steepness` and `colour-surface` lines drawn over the plain line and shown by mode, and an `arrows` symbol layer on the route with `symbol-placement: "line"`, `symbol-spacing: 120`, `icon-image: "arrow"`, `icon-rotation-alignment: "map"` (check the arrow points along the line direction, rotate 90° if not). Mode radio group and legend over the map card's lower corner, not covering the zoom buttons. Rebuild the new sources in `buildStyle` so the theme swap and reconnect keep working.
- [ ] **Step 4: Profile:** colour the area under the line by band (one `<path>` per run, classes `.grade-flat` … `.grade-very-steep` with tokens that pass contrast against the card), "Max grade {n}%" beside the axis, the band legend, a Grade column in the table. The scrub still works.
- [ ] **Step 5:** Run e2e on both projects, `pnpm typecheck && pnpm lint`, and measure first-load JS (the map work is in the MapLibre chunk; the profile change should add well under 1 KB). Look at it at 390 px and 1280 px, light and dark.
- [ ] **Step 6:** Commit: `feat(web): trail map arrows, start, POIs, photo pins and steepness or surface colouring; steepness profile; surface breakdown`.

### Task 8: Photo carousel on Explore cards

**Files:**
- Modify: `apps/web/app/(app)/explore/page.tsx` (the card `cover`), `apps/web/components/trail-card.tsx`, `apps/web/app/globals.css`
- Test: `apps/web/e2e/explore.spec.ts`

**Interfaces:**
- Consumes: `PhotoCarousel` (Task 6) with the card variant: images `loading="lazy"`, no credit (the trail page credits them), labels "Photos of {trail}".

- [ ] **Step 1: Failing e2e test** (skipped while no trail has 2+ photos): a card with 2+ photos has "Next photo of {trail}"; pressing it shows "2 of N" and doesn't open the trail; the title link still opens it.
- [ ] **Step 2:** Run. Expected: FAIL (or skipped, see Scope calls).
- [ ] **Step 3:** Implement: cards with 2–3 photos get the carousel; one photo stays `TrailCover` with the photo; none stays the drawing.
- [ ] **Step 4:** Run all Explore e2e tests, typecheck, lint, and measure first-load JS on `/explore` (expected under 200 KB; the carousel is the same chunk as the trail page's).
- [ ] **Step 5:** Commit: `feat(web): photo carousel on Explore cards`.

### Task 9: Weather through our server

**Files:**
- Create: `packages/core/src/weather.ts`, `packages/core/test/weather.test.ts`, `packages/core/test/fixtures/open-meteo.json` (hand-written from the documented response shape, 3 past days + 7 forecast days; no download), `packages/core/src/weather-cache.ts`, `packages/core/test/weather-cache.test.ts`, `apps/web/app/weather/[cell]/route.ts` (thin: allow-list, real fetcher, response), `apps/web/e2e/open-meteo-fixture.mjs`
- Modify: `apps/web/playwright.config.ts` (second `webServer` for the fixture; the app gets `OPEN_METEO_URL`), `.env.example` (`OPEN_METEO_URL=https://api.open-meteo.com`), `packages/core/src/index.ts`

**Interfaces:**
- Produces in `weather.ts`:
  - `cellOf(p: Position): string` and `cellCentre(id: string): Position | undefined` (undefined for anything not matching `^-?\d{1,4}_-?\d{1,4}$`)
  - `WEATHER_CELLS: ReadonlySet<string>` is built in the web route from `trails` (not in core, so core needs no data import here)
  - `openMeteoUrl(base: string, centre: Position): string` with `latitude`, `longitude` (2 decimals), `timezone=auto`, `timeformat=unixtime`, `past_days=3`, `forecast_days=7`, `hourly=temperature_2m,precipitation,precipitation_probability,weather_code,wind_speed_10m,wind_gusts_10m,wind_direction_10m`, `daily=weather_code,temperature_2m_max,temperature_2m_min,precipitation_sum,precipitation_probability_max,wind_speed_10m_max,wind_gusts_10m_max,wind_direction_10m_dominant,uv_index_max,sunrise,sunset`
  - `forecastSchema` (Zod) and `type Forecast = { cell: string; fetchedAt: number; timezone: string; rain72hMm: number; days: Day[]; hours: Hour[] }` with `Day = { date: string; sky: Sky; maxC: number; minC: number; rainChance: number; rainMm: number; windKmh: number; gustKmh: number; windDir: number; uv: number; sunrise: number; sunset: number }` and `Hour = { t: number; sky: Sky; tempC: number; rainChance: number; rainMm: number; windKmh: number; gustKmh: number; windDir: number }`; times in epoch seconds
  - `type Sky = "clear" | "partly" | "cloudy" | "fog" | "drizzle" | "rain" | "storm" | "snow"`; `skyOf(wmoCode: number): Sky`
  - `toForecast(cell: string, body: unknown, fetchedAt: number): Forecast` (Zod-parses the upstream body; past days and hours dropped; `rain72hMm` sums hourly precipitation in the 72 hours before `fetchedAt`, one decimal)
- Produces in core `weather-cache.ts`: `createForecastCache(base: string, fetcher: (url: string) => Promise<unknown>): { get(cell: string, now: number): Promise<Forecast> }` (fresh for 1 hour; in-flight requests for a cell shared; on a failure returns a cached copy up to 6 hours old, else throws). The route creates one cache per server process; its real fetcher uses `AbortSignal.timeout(8000)` and a `User-Agent` naming the app and its site, no visitor data.
- Produces `GET /weather/<cell>`: 404 `{ error: "unknown-cell" }` unless the cell is in `WEATHER_CELLS`; 502 `{ error: "unavailable" }` when `get` throws; else the `Forecast` with `Cache-Control: public, max-age=600`. Never logs or forwards request headers or IPs.

- [ ] **Step 1: Failing core tests:** `cellOf([149.13, -35.28])` → `"-353_1491"`; `cellCentre("-353_1491")` → `[149.15, -35.25]`; `cellCentre("abc")` → undefined. `toForecast` on the fixture gives 7 days and only future hours, `rain72hMm` equal to the fixture's hand-summed value, `skyOf(61)` → rain, `skyOf(95)` → storm, `skyOf(0)` → clear. A body missing `daily` throws.
- [ ] **Step 2: Failing cache tests:** two calls within an hour make one fetch; a call after 61 minutes refetches; two concurrent calls share one fetch; a failing fetch after 2 hours returns the old copy with its old `fetchedAt`; after 7 hours it throws.
- [ ] **Step 3:** Run both. Expected: FAIL. **Step 4:** Implement core, cache and route.
- [ ] **Step 5: Fixture server:** `e2e/open-meteo-fixture.mjs` serves `/v1/forecast` with the core fixture's shape, shifted so "today" is the real today in `Australia/Sydney`, on port 3199; it counts requests and answers `/count`. Playwright starts it and runs the app with `OPEN_METEO_URL=http://127.0.0.1:3199`.
- [ ] **Step 6: e2e:** `unknown weather cells are refused`: `/weather/0_0`, `/weather/abc` → 404 and the fixture's `/count` doesn't change; `/weather/<fixture trail's cell>` → 200 JSON with 7 days; a second request doesn't raise `/count`.
- [ ] **Step 7:** `pnpm test && pnpm typecheck && pnpm lint`, and the e2e test. Expected: PASS. Commit: `feat: weather from Open-Meteo through our server, cached per 0.1° cell for an hour`.

### Task 10: Weather panel and computed conditions

**Files:**
- Create: `packages/core/src/conditions.ts`, `packages/core/test/conditions.test.ts`, `apps/web/components/trail/weather-panel.tsx` (client, loaded by `next/dynamic`), `apps/web/components/when-visible.tsx` (client, tiny)
- Modify: `apps/web/app/(app)/trails/[slug]/page.tsx`, `apps/web/app/sw.ts` (one runtime rule), `apps/web/app/globals.css`, messages
- Test: `apps/web/e2e/trail.spec.ts`, `apps/web/e2e/offline.spec.ts`

**Interfaces:**
- Consumes: `Forecast`, `Day`, `Hour` (Task 9), `tt` (Task 2), `trailFacts`.
- Produces in `conditions.ts`:
  - `forecastView(f: Forecast, now: number): { days: Day[]; hours: Hour[]; ageS: number; old: boolean }` (drops days before today and hours before now in `f.timezone`; `old` when `now − fetchedAt > 6 h`)
  - `type Hint = { kind: "wet" | "heat" | "wind" | "daylight"; text: string; because: string }`
  - `hints(f: Forecast, trail: { exposed: boolean; timeS?: number }, now: number): Hint[]` (rules in Thresholds; `[]` when `old`)
  - `formatTime(epochS: number, timezone: string): string` ("4:50 pm", en-AU, in the trail's zone)
- `WhenVisible({ children, minHeight })`: renders a placeholder of `minHeight` until an `IntersectionObserver` (rootMargin 400 px) fires, then its children; renders children at once when `IntersectionObserver` is missing.
- The page passes `cell`, `exposed` and `timeS` to `WeatherPanel`; the panel fetches `/weather/<cell>`.

- [ ] **Step 1: Failing core tests:** 14 mm in the last 72 h → a wet hint whose `because` names 14 mm; 9.9 mm → none. 33 °C at 3 pm today → heat "this afternoon"; 33 °C at 8 pm → none; on day 3 → named by weekday. Gusts 55 km/h on an exposed trail → wind; on an unexposed one → none; 72 km/h on any → wind. Daylight: sunset 8:02 pm and `timeS` 3 h 10 min, now 1 pm → "Start by 4:50 pm…"; now 5 pm → "Starting now, you'd finish after sunset at 8:02 pm."; no `timeS` → no daylight hint. `forecastView` 7 h after `fetchedAt` → `old: true` and `hints` returns `[]`. `formatTime` for a Broken Hill sunset uses `Australia/Broken_Hill` (30 minutes behind Sydney).
- [ ] **Step 2:** Run. Expected: FAIL. **Step 3:** Implement `conditions.ts`.
- [ ] **Step 4: Failing e2e tests** (fixture Open-Meteo server):
  - `weather loads when scrolled to`: before scrolling, no request to `/weather/`; after scrolling to "Weather at the trailhead", 7 day rows, UV, wind, rain chance, "Rain in the last 72 hours", sunrise and sunset, "Open-Meteo, CC BY 4.0" with the update time; "Hour by hour" is a table.
  - `computed conditions say why`: with the fixture's rain, "Likely wet underfoot." shows with "Computed" and its reason.
  - `weather failure`: with `serviceWorkers: "block"` and `page.route("**/weather/**", r => r.fulfill({ status: 502 }))`, the panel says "Weather isn't available right now. Try again later." and the rest of the page is unchanged.
  - `no third-party calls`: during the whole visit, no request leaves our host except map tiles and photos on our CDN (extend the existing check).
  - axe on the panel: no serious violations.
- [ ] **Step 5: Implement** the panel in the mock-up's layout: 7-day row strip (each day a list item with text, not only an icon), today's UV, wind with direction, rain chance, rain in the last 72 hours, sunrise and sunset, "Hour by hour" `<details>` table for the next 24 hours, the source line, then "Conditions" with each hint ("Computed" badge, text, "Because…", source and time), the old-forecast note, the offline note when `navigator.onLine` is false ("You're offline. Last checked {ago}."), and the error state. Wrap it in `WhenVisible` with a reserved height so nothing shifts.
- [ ] **Step 6: Offline:** add a `NetworkFirst` rule for `/weather/` (cache name `weather`, `networkTimeoutSeconds: 5`, 50 entries, 7 days) before `defaultCache` in `sw.ts`; navigation handling unchanged. Add to `offline.spec.ts`: open the fixture trail, scroll to the weather, go offline, reload, scroll: the forecast and "You're offline. Last checked" show.
- [ ] **Step 7:** Run all e2e, `pnpm typecheck && pnpm lint`, and measure first-load JS on the fixture trail. Expected: under 200 KB, with the weather chunk absent from the Lighthouse run (it doesn't scroll).
- [ ] **Step 8:** Commit: `feat(web): weather panel with computed conditions, loaded when scrolled to, kept for offline`.

### Task 11: Performance, SPEC

**Files:**
- Modify: `docs/perf/2026-11-28-m2-baseline.md` (append "After M2 plan 4"), `docs/SPEC.md`

- [ ] **Step 1: Lighthouse.** Production build, the baseline doc's method, 3 runs each of the fixture trail and `/explore`. Expected: performance and accessibility 95+, first-load JS under 200 KB on both. Append the medians and what changed.
- [ ] **Step 2: SPEC.**
  - Feature inventory > 2. Trail page: tick Description, Interactive map, Elevation profile, Surface breakdown, Top sights, Tags, Nearby and similar, Data sources. Header: "(M2: done except rating, M3)". Weather: "(M2: done except fire danger and official warnings, plan 5)". Conditions: "(M2: computed done; official alerts in plan 5; community reports M3)". Actions: "(M2: share, directions, suggest an edit, GPX and KML done; FIT M4, download M5, save M3, start navigation M4, customise M6, report M3)". Explore > Result cards: note the carousel is done. If photos weren't picked, say the carousels are built but untested on real photos.
  - Models in use: the Thresholds section above.
  - Decisions made: "Weather proxy (30 Nov 2026): the web server fetches Open-Meteo per 0.1° cell of trail starts only, in-memory cache for an hour, stale copy up to 6 hours on failure; at most 2,784 calls a day, inside the free tier." and "Trail-page strings (30 Nov 2026): a second catalogue that only server code and lazy chunks import, to protect the first-load budget."
- [ ] **Step 3:** `pnpm lint && pnpm typecheck && pnpm test && pnpm mockups:check && pnpm build && pnpm e2e`. Expected: all PASS. Commit: `docs: plan 4 thresholds, decisions, SPEC ticks and Lighthouse results`.

### Task 12: Reviews and PR

- [ ] **Step 1:** Run code-simplifier on the changed code, web-design-guidelines on the trail page and Explore cards, then `/code-review`. Fix what's real; note the rest.
- [ ] **Step 2:** Ask the user, then push and open the PR: what the trail page now shows, the scope calls, first-load JS and Lighthouse before and after, "No new running costs (Open-Meteo free tier, at most 2,784 calls a day)", screenshots at 390 px and 1280 px.
- [ ] **Step 3:** When CI is green, comment `@coderabbitai review` (free plan: 1 review per hour), fix the findings, resolve the threads. Ask before merging.
