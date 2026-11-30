# M2 plan 3: Explore. Implementation plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Explore finds a trail by trail name, place, park or peak with typo tolerance. It filters and sorts on everything plan 2's data supports, lets the hiker choose where "near" means, remembers recent searches and last-viewed trails on the device, and its map clusters pins, offers "Search this area" and stays in step with the list.

**Architecture:** Matching, filtering and sorting are pure, tested functions in `packages/core` (`search.ts`, `explore.ts`), so the client component only holds state. The server page sends each card the few extra fields the filters need (tags, surface, time, route type, start, first-seen time). Distances are computed in the browser from the chosen location, which never leaves the device and never goes in the URL. The 171 KB place list is served as a static `/places.json` and fetched the first time the search box is focused. The search panel, filters sheet and location sheet are loaded with `next/dynamic` on first use, to protect the first-load JS budget. The map gets the filtered trails as props: a clustered GeoJSON point source for trail starts, the existing line source filtered to the same trails, and a highlight layer driven by a window event, like the elevation scrub.

**Tech Stack:** Next.js 16.4 App Router, React 19.3, TypeScript strict, Zod 4, MapLibre GL JS 5.24 (built-in GeoJSON clustering, `getClusterExpansionZoom` returns a Promise in v5, checked in Context7), native `<dialog>`, Vitest, Playwright + axe. No new dependencies.

**Spec:** `docs/superpowers/specs/2026-11-27-m2-explore-trail-pages-design.md` > What M2 builds > Explore, and Suggested order steps 4 and 5. `docs/SPEC.md` > Feature inventory > 1. Explore. Mock-ups: `docs/mockups/explore.html` (drawn in plan 1).

## Global Constraints

- One PR from branch `claude/elegant-morse-0cf05b`. Ask before pushing and before merging. No downloads, no Railway or Cloudflare changes.
- First-load JS stays under **200 KB** (excluding MapLibre). Baseline is 184 KB on `/explore` (`docs/perf/2026-11-28-m2-baseline.md`), so this PR has about 16 KB. The place list, search panel, sheets and map never load before first paint.
- Never call third-party servers from the browser. Search runs on the device against our own `/places.json`. Never call public Nominatim, Overpass or Photon.
- Privacy: the chosen location and GPS fix stay in `localStorage` on the device, GPS rounded to 3 decimals (about 100 m). The location never goes in the URL, a request or a log. GPS is asked for only when the person taps "Use my location" or "Near me".
- All GPS access goes through one `LocationSource` interface (CLAUDE.md > Decisions), so M8's Capacitor source can plug in.
- Honest filters: only explicit evidence matches. A trail without a tag, surface or time never matches that filter, and never shows as "no". Chip labels, verbatim: "Dogs allowed (where tagged)", "Kid-friendly (where tagged)", "Wheelchair-friendly (where tagged)". A feature or suitability chip that no trail in the data matches is hidden (SPEC > Decisions made > Wildflowers and wildlife, 29 Nov 2026).
- Every string through `t()`; en-AU; app name only from `APP_NAME`; units in metres and seconds, formatted at the edge with `formatDistance` and `formatDuration`.
- WCAG 2.2 AA: 44 px targets, visible focus, Escape closes the search panel and sheets, focus returns to the control that opened them. Every map view keeps the list as its text version, and the map's `aria-label` says so.
- Mock-ups first: Task 1 lands before any app change, and every later UI difference goes back into `docs/mockups/explore.html`.
- Existing e2e tests keep passing unchanged, except where a task says so. Keep `?q=` working (the home page links to `/explore?q=…`).
- Serwist's reload-on-online setting once broke the offline e2e (fixed in PR 17). Don't change offline navigation; if the offline test fails, check that first.

## Scope calls (for review)

- **Moved to plan 5 (alerts):** the "Hide trails with closures" filter, closure and park-alert badges on cards, and alert markers on the map. They need `alerts.json`, which plan 5 creates. The filters sheet leaves the Closures group out until then.
- **Moved to plan 4 (trail page):** the photo carousel on cards. No trail has photos picked yet (`trail-photos.json` is empty), so it can't be tested here. Plan 4 builds one carousel for the trail header and cards.
- **Fuzzy search is hand-written** (about 80 lines in `packages/core/src/search.ts`) rather than a library. It's tested in core, adds about 2 KB, and gives exact control over the ranking the design asks for (exact, then prefix, then word start, then close spelling; ties by distance). The heavy part, the place list, is still loaded lazily.
- **"The list shows the trails in view"** is read as: after the person moves the map and taps "Search this area", the list shows the trails that start inside the map's view, with an "In this map area" chip to clear it. The list doesn't silently change while the map pans.

## Thresholds (recorded in SPEC > Models in use, Task 8)

- Time bands: under 1 h (`< 3600 s`), 1 to 3 h (`3600–10800 s`), 3 h or more (`> 10800 s`).
- Distance from the chosen location: within 10, 25, 50 or 100 km of the trail start.
- Surface chip: matches when that surface covers **at least 50%** of the trail's length. Several surface chips match any of them.
- Features and suitability chips: every selected chip must match (AND). "Dogs allowed (where tagged)" matches `dogs-allowed` or `dogs-leashed`.
- Search: query and names normalised (lower case, accents and punctuation removed). Tiers: exact name 4, name starts with the query 3, every query word starts a word in the name 2, every query word within 1 edit (words of 4 to 7 letters) or 2 edits (8 or more) of a word in the name 1. Words under 4 letters must match as a prefix. Trails also match on their park name, one tier lower. Up to 5 trails and 3 of each place kind.
- Map: clusters up to zoom 10 (radius 50 px), start pins up to zoom 12, route lines from zoom 10.
- Last viewed and recent searches: 5 each, newest first, duplicates moved to the top.

## Review Focus

1. A browser where `localStorage` throws (Safari private mode, blocked site data): Explore must still work, with nothing remembered → Task 5 e2e `works when device storage is blocked`.
2. A last-viewed trail that the nightly refresh has since removed: it must not appear (it would be a 404) → Task 6 e2e `last viewed skips trails that no longer exist`.
3. GPS denied, or a fix outside the ACT and NSW: the list stays sorted from Canberra, with a plain message, not an empty or broken list → Task 5 e2e `GPS outside the region keeps Canberra`.
4. Offline after the place list loaded once: search must still find a place, from the service worker cache → Task 8 addition to `e2e/offline.spec.ts`.
5. Filters that match nothing: the list says so with a "Clear filters" button, and the map shows no pins, never the previous set → Task 4 e2e `no matches offers to clear filters`, Task 7 e2e checks the point source is empty.

---

### Task 1: Mock-up gaps

The mock-up already has the search panel, location sheet, filters sheet, clusters and "Search this area" (plan 1). This task fixes what doesn't match the data or this plan's states.

**Files:**
- Modify: `docs/mockups/explore.html` (and `mockups.css` only for a shared piece)

- [ ] **Step 1: Search results match the data.** Places have no state and peaks have no height in `places.json`, so: "Tidbinbilla, ACT" → "Tidbinbilla" with meta "Town or suburb, 38 km away"; the peak meta "1,615 m, 3 trails go near it" → "Peak, 41 km away". Add a "Waterfalls" group with one row ("Ginninderra Falls", "Waterfall, 18 km away"). Add a third state `data-q="none"` with "No trails or places match “tidbinx”. Check the spelling or try a shorter name." and a mock-up switcher button for it.
- [ ] **Step 2: Location sheet states.** Under the rows add two notes, shown by `data-set="loc=denied|outside"`: "Location is off for this site, so trails are sorted from Canberra. You can turn it on in your browser's settings." and "You're outside the ACT and NSW, so trails are sorted from Canberra." Typing in "Type a town or suburb" shows a short `.rows` result list (2 places), like the search panel.
- [ ] **Step 3: Results bar and filters.** After "Search this area" is tapped (`data-set="area=on"`), the results bar shows a pressed chip "In this map area" with a close icon (`aria-label="Show all trails again"`). Rename the filters group "Distance from me" to "Distance from Canberra" (it follows the chosen location). Remove the Closures group (plan 5 adds it back with the feed) and the Wildflowers and Wildlife chips (SPEC decision). Add the empty state under the cards: "No trails match these filters." with a "Clear filters" button (`data-set="results=none"`).
- [ ] **Step 4:** `node docs/mockups/check.mjs`. Expected: all OK. View at 320 px and 1280 px with `python3 -m http.server 4173 --directory docs/mockups`: no sideways scroll with the panel or a sheet open.
- [ ] **Step 5:** Commit: `docs(mockups): Explore search, location and filter states match plan 3`.

### Task 2: Unified search matching (core)

**Files:**
- Create: `packages/core/src/search.ts`, `packages/core/test/search.test.ts`
- Modify: `packages/core/src/index.ts` (export)

**Interfaces:**
- Produces:
  - `normalise(s: string): string` (NFKD, accents stripped, lower case, `'` removed, other non-alphanumerics to single spaces, trimmed)
  - `matchScore(query: string, name: string): 0 | 1 | 2 | 3 | 4` (tiers from Thresholds; both arguments raw, normalised inside)
  - `type SearchItem<T> = { name: string; also?: string; at: Position; value: T }` (`also` is the park name for trails, matched one tier lower)
  - `rank<T>(query: string, items: readonly SearchItem<T>[], from: Position, limit: number): { item: SearchItem<T>; score: number; distM: number }[]` (score > 0 only; score desc, then `distM` asc; at most `limit`)

- [ ] **Step 1: Write the failing tests.**
  - `normalise("Bradley's Creek")` → `"bradleys creek"`; `normalise("Mt. Kosciuszko  (Kunama Namadgi)")` → `"mt kosciuszko kunama namadgi"`; `normalise("Ngunnawal Café")` → `"ngunnawal cafe"`.
  - `matchScore`: `("black mountain", "Black Mountain")` → 4; `("black mou", "Black Mountain Summit Walk")` → 3; `("summit black", "Black Mountain Summit Walk")` → 2; `("tidbinbila", "Tidbinbilla")` → 1 (one letter missing); `("tidbinblila", "Tidbinbilla")` → 1 (two edits, 8+ letters); `("gibraltr", "Gibraltar Peak")` → 1; `("bla", "Black Mountain")` → 3 but `("blk", "Black Mountain")` → 0 (short words need a prefix); `("xyz", "Black Mountain")` → 0; `("", "Black Mountain")` → 0.
  - `rank`: two items with equal score sort nearer first; a name match outranks an `also` (park) match; `limit` 2 of 5 matches returns 2; an empty query returns `[]`.
- [ ] **Step 2:** `pnpm --filter @trailaroo/core test`. Expected: FAIL (module missing).
- [ ] **Step 3: Implement** `search.ts`. Edit distance is optimal string alignment (transpositions count as 1), stopping early once a row exceeds the allowed distance. A query word may also match the same-length prefix of a name word within the allowed edits, so typing "tidbinbil" still finds "Tidbinbilla".
- [ ] **Step 4:** Add a timing test: `rank` over 11,000 generated names with a 6-letter typo query finishes in under 50 ms (guards keystroke lag on phones; the real list is 10,716 places).
- [ ] **Step 5:** `pnpm --filter @trailaroo/core test && pnpm typecheck`. Expected: PASS. Commit: `feat(core): typo-tolerant search ranking for trails and places`.

### Task 3: Explore filters and sorts (core)

**Files:**
- Create: `packages/core/src/explore.ts`, `packages/core/test/explore.test.ts`
- Modify: `packages/core/src/index.ts`, `packages/core/src/trail.ts` (add `firstSeenMs`)

**Interfaces:**
- Consumes: `TagKind` (suitability.ts), `SurfaceKind`, `surfaceBreakdown` (surface.ts), `Difficulty`, `Family`, `distanceM`.
- Produces:
  - `firstSeenMs(id: string): number` in `trail.ts` (the UUIDv7 timestamp: the first 48 bits)
  - `type ExploreTrail = { slug: string; name: string; park?: string; family: Family; difficulty?: Difficulty; lengthM: number; gainM?: number; timeS?: number; routeType?: "loop" | "one-way"; tags: TagKind[]; surface?: SurfaceKind; start: Position; firstSeenMs: number }` (`surface` is the kind covering at least 50% of the length, never `"unknown"`)
  - `exploreTrail(trail: Trail, facts?: { difficulty: Difficulty; timeS: number }): ExploreTrail`
  - `type Filters = { fam?: Family; diff?: Difficulty; len?: "short" | "mid" | "long"; climb?: "low" | "mid" | "high"; time?: "under1" | "1to3" | "over3"; route?: "loop" | "one-way"; feat: FeatureChip[]; suit: SuitChip[]; surf: Exclude<SurfaceKind, "unknown">[]; within?: 10 | 25 | 50 | 100 }`
  - `FEATURE_CHIPS = ["views","waterfall","lake","river","beach","forest","historic","cave"] as const`; `SUIT_CHIPS = ["dogs","kids","wheelchair"] as const`
  - `type Sort = "relevant" | "closest" | "newest" | "shortest" | "longest" | "flattest" | "steepest"`
  - `parseFilters(params: URLSearchParams): { filters: Filters; sort?: Sort }` (unknown values ignored, never thrown) and `filterParams(filters: Filters, sort: Sort): URLSearchParams` (list params comma-separated: `feat=waterfall,views`; `sort=closest` omitted)
  - `matches(trail: ExploreTrail, f: Filters, from: Position): boolean`
  - `sortTrails(list: ExploreTrail[], sort: Sort, from: Position, scores?: Map<string, number>): ExploreTrail[]` (`relevant` uses `scores` by slug, then closest; trails missing a value for the sort, such as no climb data, go last)
  - `chipsWithData(trails: ExploreTrail[]): { feat: FeatureChip[]; suit: SuitChip[]; surf: SurfaceKind[] }` (chips with at least one matching trail)
  - `activeCount(f: Filters): number` (filters inside the sheet, for "Filters (2)")

- [ ] **Step 1: Write the failing tests.**
  - `firstSeenMs("0193b0c2-8000-7000-8000-000000000000")` → `0x0193b0c28000`.
  - `exploreTrail`: surface runs 60% gravel → `surface: "gravel"`; 40% gravel, 30% dirt, 30% unknown → no `surface`; tags become their `tag` names.
  - `matches`, one test each: time band without `timeS` → false; `route: "loop"` with no stats → false; `feat: ["waterfall","views"]` needs both; `suit: ["dogs"]` matches `dogs-leashed`, not `dogs-not-allowed`, not a trail without dog tags; `surf: ["sealed","gravel"]` matches either; `within: 10` keeps a start 9 km away and drops 11 km; an empty `Filters` matches everything.
  - `parseFilters(new URLSearchParams("feat=waterfall,bogus&within=7&time=1to3&sort=newest"))` → `feat: ["waterfall"]`, no `within`, `time: "1to3"`, `sort: "newest"`; `filterParams` round-trips it.
  - `sortTrails`: `newest` by `firstSeenMs` desc; `steepest` puts trails without `gainM` last; `relevant` orders by score then distance.
  - `chipsWithData` on trails tagged only `views` → `feat: ["views"]`, `suit: []`.
- [ ] **Step 2:** Run. Expected: FAIL.
- [ ] **Step 3: Implement** `explore.ts`. Move the length and climb bands from `explore-view.tsx` here unchanged (same split points), so there is one definition.
- [ ] **Step 4:** `pnpm --filter @trailaroo/core test && pnpm typecheck`. Expected: PASS. Commit: `feat(core): Explore filters, sorts and shareable filter links`.

### Task 4: Explore cards, filters sheet and sorts in the app

**Files:**
- Create: `apps/web/components/explore/filters-sheet.tsx`, `apps/web/components/explore/sheet.tsx` (a small `<dialog>` wrapper: `showModal`, Escape, close button, focus back to the opener)
- Modify: `apps/web/app/(app)/explore/page.tsx`, `apps/web/app/(app)/explore-view.tsx`, `apps/web/app/globals.css`, `packages/core/src/messages/en-AU.json`
- Test: `apps/web/e2e/explore.spec.ts`

**Interfaces:**
- Consumes: everything Task 3 produces; `rank` from Task 2 for `q`.
- Produces: `type ExploreCard = ExploreTrail & { facts: string; metaBase: string; cover: ReactNode }` (the "km away" part of the meta line is now added in the browser from the chosen location); `Sheet` component `({ id, title, open, onClose, children, foot }: SheetProps)` reused by Tasks 5 and 6.

- [ ] **Step 1: Write the failing e2e tests** in `explore.spec.ts`:
  - `filters sheet narrows the list and is shareable`: open "Filters", press "Waterfall", the button reads "Show N trails" with N smaller than the total, close; URL has `feat=waterfall`; the chip reads "Filters (1)"; reload keeps it; every card's trail page lists a waterfall tag (check the first card only, via its data attribute `data-tags`).
  - `honest suitability chips`: the sheet shows "Dogs allowed (where tagged)" and the note "Only trails where the map data says so. A trail without data isn't marked either way."; it has no "Wildflowers" or "Wildlife" chip.
  - `no matches offers to clear filters`: `/explore?feat=cave,beach&within=10` shows "No trails match these filters." and "Clear filters" brings the full count back.
  - `newest and most relevant sorts`: "Newest" is in the sort list; "Most relevant" appears only when `q` is set, and is then the default.
  - axe has no serious violations with the sheet open.
- [ ] **Step 2:** `pnpm --filter @trailaroo/web e2e explore`. Expected: the new tests FAIL.
- [ ] **Step 3: Page data.** `page.tsx` builds cards with `exploreTrail(trail, trailFacts(trail))` plus `facts`, `metaBase` (family and park) and `cover`. The view computes distance and the meta line with `formatDistance` from the chosen location (Canberra until Task 5).
- [ ] **Step 4: View.** Replace the local bands and sorts with Task 3's functions. State is one `Filters` object read from and written to the URL with `parseFilters` and `filterParams` (keeps today's params: `q`, `len`, `climb`, `fam`, `diff`, `sort`, `view`). `q` filters with `rank` over name and park (limit = all), and its scores feed `relevant`. Add `data-tags` on each card (space-separated) for tests. Empty state: "No trails match these filters." with "Clear filters" (keeps `q`), and today's `explore.none` text when only `q` is set.
- [ ] **Step 5: Filters sheet** (`next/dynamic`, loaded on first open). Groups in the mock-up's order, each a labelled `role="group"`: Time, Route type, Features, Suitable for (with the note), Surface, Distance from {place}. Only chips from `chipsWithData`. Footer: "Clear all" and "Show {count} trails" (live count, "Show 1 trail" for one). The inline length, climb and difficulty rows stay as they are.
- [ ] **Step 6:** Run the e2e tests and `pnpm typecheck && pnpm lint`. Expected: PASS, including every existing Explore test.
- [ ] **Step 7:** Measure first-load JS on `/explore` with the baseline doc's Lighthouse method. Expected: under 200 KB. If over, stop and report before going on.
- [ ] **Step 8:** Commit: `feat(web): Explore filters for time, route, features, suitability, surface and distance; newest and relevant sorts`.

### Task 5: Location chooser

**Files:**
- Create: `apps/web/lib/location.ts`, `apps/web/lib/device-store.ts`, `apps/web/components/explore/location-sheet.tsx`, `apps/web/app/places.json/route.ts`, `apps/web/lib/places.ts`
- Modify: `packages/core/src/config.ts` (storage keys), `packages/core/package.json` (export `./data/places.json`), `apps/web/app/(app)/explore-view.tsx`, `packages/core/src/messages/en-AU.json`
- Test: `apps/web/e2e/explore.spec.ts`

**Interfaces:**
- Produces in `device-store.ts`: `readStored<T>(key: string, schema: z.ZodType<T>): T | undefined`, `writeStored(key: string, value: unknown): void`, `clearStored(key: string): void`. All wrapped in try/catch: blocked or full storage means "nothing remembered", never an error.
- Produces in `location.ts`:
  - `interface LocationSource { current(): Promise<Position> }`, rejecting with `LocationError` (`reason: "denied" | "unavailable" | "timeout"`)
  - `browserLocation: LocationSource` (the only `navigator.geolocation` call in the app: `getCurrentPosition`, `enableHighAccuracy: false`, `timeout: 10000`, `maximumAge: 60000`; result rounded to 3 decimals)
  - `type Chosen = { kind: "home" } | { kind: "gps"; at: Position } | { kind: "place"; name: string; at: Position; bbox?: BBox }` with Zod `chosenSchema`
  - `useChosenLocation(): { chosen: Chosen; from: Position; label: string; choose(c: Chosen): void }` (reads `LOCATION_KEY` after mount; `label` is "Canberra", "your location" or the place name)
  - `inRegion(p: Position): boolean` (inside `ACTIVE_REGION.bbox`)
- Produces in `config.ts`: `LOCATION_KEY = "location"`, `RECENT_SEARCHES_KEY = "recent-searches"`, `LAST_VIEWED_KEY = "last-viewed"`.
- Produces `GET /places.json`: `force-static`, the file parsed with `placeFileSchema` at build time and returned as-is.
- Produces `loadPlaces(): Promise<Place[]>` in `lib/places.ts`: one fetch per page load, memoised, Zod-parsed; rejects on failure so callers can say "Places couldn't load. Trails still search."

- [ ] **Step 1: Write the failing e2e tests:**
  - `use my location sorts from the device`: context with `geolocation` at Mount Ainslie and the permission granted; open "Change", tap "Use my location"; the results bar reads "Near your location"; the first card is within 5 km; reload keeps it.
  - `GPS outside the region keeps Canberra`: geolocation in Melbourne; after "Use my location" the sheet says "You're outside the ACT and NSW, so trails are sorted from Canberra." and the bar still reads "Near Canberra".
  - `GPS denied`: no permission granted; the sheet shows the "Location is off for this site…" note.
  - `a typed place moves the location`: type "Katoomba" in "Type a town or suburb", pick it; the bar reads "Near Katoomba"; the first card's meta is under 30 km away.
  - `works when device storage is blocked`: `addInitScript` makes `localStorage.getItem` and `setItem` throw; Explore lists trails, choosing a place still works for the visit, and no page error is logged.
  - The location never appears in the URL: after each of the above, `page.url()` has no `-35.` or `149.`.
- [ ] **Step 2:** Run. Expected: FAIL.
- [ ] **Step 3: Implement** `device-store.ts`, `location.ts` and the location sheet (rows "Use my location" with "Your phone will ask first", "Home area: Canberra" with `aria-current` when chosen, then the place field; typed places use `rank` over `loadPlaces()`, limit 5, fetched when the sheet first opens). The results bar shows "Near {label}" and "Change". `within` and the "closest" sort use `from`. Copy from Task 1's mock-up, verbatim.
- [ ] **Step 4:** Run the e2e tests, `pnpm typecheck && pnpm lint`. Expected: PASS.
- [ ] **Step 5:** Commit: `feat(web): choose where "near" means: home area, GPS or a typed place, kept on the device`.

### Task 6: Unified search panel, recent searches and last viewed

**Files:**
- Create: `apps/web/components/explore/search-panel.tsx`, `apps/web/components/remember-viewed.tsx`
- Modify: `apps/web/app/(app)/explore-view.tsx`, `apps/web/app/(app)/trails/[slug]/page.tsx` (render `RememberViewed`), `packages/core/src/messages/en-AU.json`
- Test: `apps/web/e2e/explore.spec.ts`

**Interfaces:**
- Consumes: `rank` (Task 2), `Place`, `PlaceKind` (core `places.ts`), `device-store`, `Chosen` and `loadPlaces()` (Task 5).
- Produces:
  - `RememberViewed({ slug, name, park }: { slug: string; name: string; park?: string })`: writes `LAST_VIEWED_KEY` (`{ slug, name, park, at: epoch ms }[]`, 5 max) after mount.
  - Recent searches in `RECENT_SEARCHES_KEY`: `({ kind: "q"; q: string } | { kind: "place"; place: Place })[]`, 5 max, saved when a query is submitted or a place is picked.

- [ ] **Step 1: Write the failing e2e tests:**
  - `search groups trails and places`: type "tidbin"; the panel shows headings "Trails" and "Parks", and "Tidbinbilla Nature Reserve" under Parks; type "tidbinbila" (typo) and the same park is still there.
  - `picking a park moves the location`: pick "Namadgi National Park"; the box clears, the bar reads "Near Namadgi National Park", and "Namadgi National Park" is in Recent searches next time the box is focused; "Clear" empties them.
  - `last viewed`: open a trail page, come back to Explore, focus the box: "Last viewed" lists that trail; "Clear" empties it.
  - `last viewed skips trails that no longer exist`: seed `last-viewed` with `[{slug:"gone-1",name:"Gone",at:0}]` via `addInitScript`; the panel doesn't show "Gone".
  - `keyboard`: Tab from the box reaches the first result; Escape closes the panel and focus is back on the box.
  - `search stays on our servers`: after typing, the only new requests are to `/places.json` on our own host.
- [ ] **Step 2:** Run. Expected: FAIL.
- [ ] **Step 3: Implement** the panel (`next/dynamic`, loaded on first focus of the box, which also starts `loadPlaces()`). Empty box: "Near me" (asks via `browserLocation`), Recent searches, Last viewed (only slugs present in the cards), the note "Recent searches and last viewed are kept on this device only." Typed: groups Trails (5), Places, Parks, Peaks, Lakes, Waterfalls, Lookouts (3 each), hiding empty groups; meta lines from Task 1's mock-up ("{n} trails" for parks, counted from cards with that park; "{kind}, {distance} away" for the rest); the matched part wrapped in `<mark>` when the tier is 3 or 4. The "no matches" state when everything is empty. Footer note "Places from OpenStreetMap. Search runs on this device; nothing you type is sent anywhere." Picking a trail links to it; a place, park, peak, lake, waterfall or lookout calls `choose({ kind: "place", … })` (parks pass their bbox) and clears `q`.
- [ ] **Step 4:** The box keeps `aria-controls="search-panel"` and `aria-expanded`; its label stays "Trails across the ACT and NSW" (existing tests use it); the placeholder becomes "Trail, place, park or peak…".
- [ ] **Step 5:** Run the e2e tests, `pnpm typecheck && pnpm lint`, and measure first-load JS again (expected under 200 KB; the panel and place list must not appear in the first-load scripts).
- [ ] **Step 6:** Commit: `feat(web): unified search across trails, places, parks and peaks; recent searches and last viewed on the device`.

### Task 7: Explore map: clusters, "Search this area", list and map in step

**Files:**
- Create: `apps/web/lib/map-events.ts`
- Modify: `apps/web/components/trail-map.tsx`, `apps/web/app/(app)/explore-view.tsx`, `apps/web/app/globals.css`, `packages/core/src/messages/en-AU.json`, `docs/mockups/explore.html` (only if the built map differs)
- Test: `apps/web/e2e/explore.spec.ts`

**Interfaces:**
- Produces in `map-events.ts`: `HIGHLIGHT_EVENT = "trail-highlight"` (`CustomEvent<string | null>`, a slug) and `highlight(slug: string | null): void`. Kept out of `trail-map.tsx` so the list never imports MapLibre.
- Changes `TrailMap`'s `mode: "all"` props to `{ mode: "all"; label: string; trails: { slug: string; start: Position }[]; focus: BBox; onArea: (bbox: BBox) => void }`.

- [ ] **Step 1: Write the failing e2e tests** (desktop project, where the map shows beside the list):
  - `clusters show counts and the map follows the filters`: the map container's `data-trail-count` (the number of features last set on the `starts` source) equals the list count; after the Waterfall filter it equals the new count; with `?feat=cave,beach&within=10` it is 0.
  - `search this area`: drag the map; "Search this area" appears; tap it; the "In this map area" chip shows and the count is lower than before; the chip's "Show all trails again" restores it.
  - `hover highlights the route`: hovering the first card sets `data-highlight` on the map container to that card's slug; moving away clears it.
  - `a picked place moves the map`: after picking "Katoomba" the map's `data-center` is within 0.2° of Katoomba.
  - Existing `The map loads only from our own servers` still passes.
- [ ] **Step 2:** Run. Expected: FAIL.
- [ ] **Step 3: Implement** in `trail-map.tsx`, for `mode: "all"`:
  - a `starts` GeoJSON source with `cluster: true`, `clusterMaxZoom: 10`, `clusterRadius: 50`; layers `clusters` (circle, radius by `point_count` steps), `cluster-count` (symbol, `point_count_abbreviated`, `text-font: ["Noto Sans Medium"]`, which the app serves), `start-pin` (unclustered, `maxzoom: 12`); colours from the CSS tokens like the existing layers;
  - `trail-casing` and `trail-line` get `minzoom: 10` and a filter `["in", ["get", "slug"], ["literal", slugs]]`; a `trail-hl` line layer and `start-hl` circle layer draw the highlighted trail;
  - on `trails` change: `setData` on `starts` and `setFilter` on the line layers; set `data-trail-count`;
  - on `focus` change: `fitBounds(focus, { padding: 40 })`, then set `data-center`;
  - a user-started `moveend` (event has `originalEvent`) shows a "Search this area" button over the map; clicking it calls `onArea(map.getBounds().toArray().flat())` and hides it;
  - cluster click → `await getClusterExpansionZoom(id)` then `easeTo`; pin click → the trail page (as the line click does now);
  - keep the theme swap and the reconnect path working with the new sources (rebuild them in `buildStyle`).
- [ ] **Step 4: View.** Pass the filtered list's `{slug, start}` (not just the shown page of 24), `focus` from the chosen location (home: `HOME_AREA.bbox`; place: its bbox or a box of ±0.05° around it), and `onArea`, which sets an area filter (trail start inside the bbox) and shows the "In this map area" chip. Each card calls `highlight(slug)` on `mouseenter` and `focusin`, and `highlight(null)` on leave and `focusout` (same rules as the mock-up). Update `explore.mapLabel` to say clusters show counts and the list is the text version.
- [ ] **Step 5:** Run the e2e tests on both projects, `pnpm typecheck && pnpm lint`. Expected: PASS. Look at it in the browser at 390 px and 1280 px, dark and light: clusters readable, "Search this area" doesn't cover the zoom buttons.
- [ ] **Step 6:** Commit: `feat(web): Explore map clusters, Search this area, and list and map kept in step`.

### Task 8: Offline, performance, SPEC

**Files:**
- Modify: `apps/web/e2e/offline.spec.ts`, `apps/web/app/sw.ts` (only if Step 1 shows `/places.json` isn't cached), `docs/SPEC.md`, `docs/perf/2026-11-28-m2-baseline.md` (append a row)

- [ ] **Step 1: Offline test.** Add to `offline.spec.ts`: load `/explore`, focus the box (loads `/places.json`), go offline, reload, type "katoomba": the Places group shows "Katoomba". If it fails because the service worker didn't cache `/places.json`, add a `StaleWhileRevalidate` rule for exactly that path in `sw.ts` and re-run. Don't touch navigation handling.
- [ ] **Step 2: Lighthouse.** Production build, the baseline doc's method, 3 runs of `/explore`. Append the median to the baseline doc as "After M2 plan 3". Expected: performance and accessibility 95+, first-load JS under 200 KB.
- [ ] **Step 3: SPEC.**
  - Feature inventory > 1. Explore: tick "Last viewed and recent searches", "Location: …", "Map view: …"; for unified search, filters, sorts and result cards add the note "(M2: done except rating, which is M3, closures, which come with the alerts feed, and the card photo carousel, which comes with the trail page)" and leave them unticked.
  - Models in use: the Thresholds section above.
  - Decisions made: "Fuzzy search (29 Nov 2026): hand-written ranking in packages/core, no library", and "Search this area (29 Nov 2026): the list follows the map only after the person taps it".
- [ ] **Step 4:** `pnpm lint && pnpm typecheck && pnpm test && pnpm build && pnpm e2e`. Expected: all PASS. Commit: `test(web): Explore search offline; record plan 3 thresholds and decisions in SPEC`.

### Task 9: Reviews and PR

- [ ] **Step 1:** Run code-simplifier on the changed code, web-design-guidelines on Explore, then `/code-review`. Fix what's real; note the rest.
- [ ] **Step 2:** Ask the user, then push and open the PR: what Explore now does, the scope calls above, first-load JS and Lighthouse before and after, "No new running costs", screenshots at 390 px and 1280 px.
- [ ] **Step 3:** When CI is green, comment `@coderabbitai review` (free plan: 1 review per hour), fix the findings, resolve the threads. Ask before merging.
