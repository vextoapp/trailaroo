# M2 plan 6: 3D flyover, photo tour, hallway-test kit and SPEC ticks. Implementation plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** The trail page map gets a "3D flyover" (the camera flies along the route over the Mapterhorn terrain we already host) and a "Photo tour" (steps through the trail's photos on the map), both loaded only when tapped. `docs/hallway-test/` gets a one-page script and a results template for the 5-person test. SPEC gets its M2 ticks, and the items M2 deferred move into the M3–M7 checks.

**Architecture:** Pure maths in `packages/core/src/flyover.ts` (imported as `@trailaroo/core/flyover`, never through `@trailaroo/core/client`): sample the route into a camera path with smoothed bearings, pick a duration from the length, interpolate the camera at a moment, and order photos along the route. The two buttons and the control bar live in `components/trail-map.tsx`, which is already a lazy chunk. The camera loop (`components/trail/flyover.ts`, no React) loads with `import()` on the first tap, turns on terrain with `map.setTerrain`, drives `map.jumpTo` from `requestAnimationFrame`, and puts the map back exactly as it was when it stops. Strings come from the trail catalogue on the server as props, like the colour switch labels.

**Tech Stack:** MapLibre GL JS 5.24.1 (`setTerrain`, `jumpTo`, `flyTo`, `fitBounds`; checked with Context7 on 1 Dec 2026), React 19 / Next.js 16.4, Vitest, Playwright + axe.

**Spec:** `docs/superpowers/specs/2026-11-27-m2-explore-trail-pages-design.md` > Trail page > "3D flyover and photo tour"; "Trail pages, performance, hallway test"; Suggested order steps 9 and 10; Needs a person. `docs/SPEC.md` > Feature inventory 1 and 2; Acceptance checks > M2; Decisions made. Mock-up: `docs/mockups/trail.html` (`.map-modes` already has the two buttons).

## Is it worth it? (said plainly)

- **3D flyover: yes, build it.** It works on every trail today, uses terrain tiles already on R2 (no new service, $0), and costs almost nothing in first-load JS because it loads on tap. Honest limit: our terrain stops at zoom 11 (about 30–75 m per pixel), so hills look soft, not crisp. Good enough for "how big is the climb", not a photo-real view.
- **Photo tour: build it small, and know it can't be seen yet.** No trail has any picked photos (`trail-photos.json` is `{}`), and a tour needs 2 or more. It's about 80 lines on top of the flyover (same bar, same camera), the ordering is unit-tested, and its e2e test is written but skips until a trail has 2+ photos, exactly like the carousel. **The way to see it for real is a maintainer step: pick photos for a few trails with `pnpm data:photos`.** If you'd rather not ship code nobody has seen working, the alternative is to move the photo tour to M3, when community photos arrive. My recommendation is to build it now: it's cheap, and the photo picker can fill it any day.

## Global Constraints

- One PR from branch `claude/compassionate-jones-14e860`. Ask before pushing and merging. No Railway, Cloudflare or Sentry changes. No new dependencies, no new service, $0 a month.
- **First-load JS:** measure the trail page first (Task 1 Step 1, Lighthouse method in `docs/perf/2026-11-28-m2-baseline.md`; the brief says 198.2 kB). It may grow by at most **0.3 kB**, and must stay under 200 kB. The camera loop and core maths load only on tap. Never import new code through `@trailaroo/core/client`.
- **Reduced motion** (`matchMedia("(prefers-reduced-motion: reduce)")`, read when the person taps): no camera animation at all. Flyover becomes a still 3D view of the whole route (tilted, terrain on) with the note "Reduced motion is on, so this is a still 3D view of the route."; photo tour moves with `jumpTo`, never `flyTo`.
- **Text equivalent:** the control bar always has a link "Route in words" to the existing `<details class="route-words">` (it opens it and moves focus to its summary). The photo tour's text version is the photo itself with its title and credit, in the page, not on the canvas.
- **Accessibility (WCAG 2.2 AA):** buttons are real `<button>`s with 44 px targets; one polite status line (`role="status"`) says "Flyover playing.", "Flyover paused.", "Flyover finished." or "Photo 2 of 3: {title}." when they happen, never per frame; the distance readout is not live. Escape stops either mode; focus goes back to the button that started it. The person can always pause (WCAG 2.2.2): the flyover is longer than 5 s.
- **The person wins:** a drag, pinch, wheel or key on the map pauses the flyover. Going offline, hiding the tab, or a theme change (which rebuilds the style) stops or pauses it cleanly.
- **Values (record in SPEC > Models in use):** camera pitch 60°, zoom 14, terrain exaggeration 1.5, path sampled every 25 m, bearing looks 250 m ahead, duration 6 s per km clamped to 20–90 s; photo tour pitch 50°, zoom 15.
- Strings in `packages/core/src/messages/en-AU.trail.json`, passed to the map as props (no catalogue in the chunk). Attribution: the map already credits Mapterhorn; photos show `PhotoCredit` (author, licence, link).
- No third-party calls from the browser: terrain and photos come from `TILES_URL`.
- e2e tests that touch the map keep `serviceWorkers: "block"` where they mock the network.

## Review Focus

1. **A route in pieces** (two lines with a gap, which the pipeline allows up to 10%): the camera jumps across the gap rather than flying a crazy bearing → Task 2 test `path across a gap keeps the bearing of the piece`.
2. **Very short and very long trails** (300 m, 45 km): duration clamps at 20 s and 90 s; a 2-point line still gives a path → Task 2 tests `duration clamps` and `two-point line`.
3. **The person grabs the map mid-flyover:** it pauses, and Play resumes from the same point, not from the start → Task 3 e2e `dragging pauses`.
4. **Theme change or going offline mid-flyover:** it stops, terrain is off, pitch is 0 and the route fits again; no stray control bar → Task 3 e2e `theme change stops the flyover`.
5. **Reduced motion:** no `requestAnimationFrame` camera loop runs at all, in either mode → Task 3 e2e `reduced motion shows a still 3D view` (asserts `data-tour="still"` and that the camera doesn't change over 1 s).

---

### Task 1: Baseline and mock-ups

**Files:**
- Modify: `docs/mockups/trail.html`, `docs/mockups/mockups.css`, `docs/mockups/mockups.js` (only if the state switcher lives there)

- [ ] **Step 1: Measure the baseline.** `pnpm build`, `pnpm --filter web start -p 3200`, 3 Lighthouse runs on `/trails/hermitage-foreshore-walk-1459181` with the perf doc's method. Write the median first-load JS (kB, MapLibre chunk subtracted) into the SDD ledger. This is the number Task 3 compares against.
- [ ] **Step 2: Flyover states** in the trail mock-up's map, switchable like the safety states: "Playing" (the `.map-modes` buttons replaced by a bar at the bottom of the map: Pause, Stop, readout "1.2 km of 4.1 km", link "Route in words"); "Paused" (Play instead of Pause); "Still 3D" (no Pause, the reduced-motion note, Stop, link). The SVG map gets a tilted look (CSS `transform: perspective(…) rotateX(…)` on the drawing only) so the states read at a glance.
- [ ] **Step 3: Photo tour state:** a card over the lower map (below it on screens under 480 px wide) with the photo (`photos/` sample), its title, the credit line, "Photo 2 of 3", Previous, Next and Close. Previous is disabled on the first photo, Next on the last.
- [ ] **Step 4:** `node docs/mockups/check.mjs` → all OK. View each state at 320 px and 1280 px: no sideways scroll, every button 44 px, focus visible in both themes.
- [ ] **Step 5:** Commit: `docs(mockups): 3D flyover and photo tour states`.

### Task 2: Camera path maths (core)

**Files:**
- Create: `packages/core/src/flyover.ts`, `packages/core/test/flyover.test.ts`
- Modify: `packages/core/package.json` (export `"./flyover": "./src/flyover.ts"`)

**Interfaces:**
- Consumes: `distanceM`, `nearestOnLines` (`geo.ts`), `Position`.
- Produces:
  - `FLYOVER = { pitch: 60, zoom: 14, exaggeration: 1.5, stepM: 25, lookAheadM: 250, sPerKm: 6, minS: 20, maxS: 90, tourPitch: 50, tourZoom: 15 } as const`
  - `type CameraPoint = { at: Position; bearing: number; distM: number }`
  - `flyoverPath(lines: Position[][]): CameraPoint[]`: points every `stepM` along each line in order (always including each line's ends); `distM` runs on across lines without counting gaps; `bearing` (0–360, clockwise from north) points from the point to the spot `lookAheadM` further along **the same line** (at a line's end, the bearing of its last step), so bearings never span a gap.
  - `flyoverDurationS(lengthM: number): number`: `lengthM / 1000 * sPerKm`, clamped to `[minS, maxS]`.
  - `cameraAt(path: CameraPoint[], fraction: number): CameraPoint`: linear in `distM`; bearing interpolated the short way round (350° → 10° passes 0°); fraction clamped 0–1.
  - `tourOrder<T extends { at: Position }>(photos: readonly T[], lines: Position[][]): T[]`: sorted by `nearestOnLines(at, lines).atM`, ties keep their input order.
- [ ] **Step 1: Failing tests:** a 1 km straight north line → points at 0, 25 … 1000 m, every bearing ≈ 0; a line due east → ≈ 90; `two-point line` (30 m) → 2 points, both bearings equal; `path across a gap keeps the bearing of the piece` (a north piece then, 2 km away, an east piece → the north piece's last point has bearing ≈ 0, the east piece's first ≈ 90, `distM` continuous); `duration clamps` (300 m → 20, 5 km → 30, 45 km → 90); `cameraAt` at 0, 0.5, 1 and −1 / 2 (clamped); bearings 350 and 10 halfway → 0; `tourOrder` puts a photo near the end after one near the start, whatever their input order.
- [ ] **Step 2:** `pnpm --filter @trailaroo/core test flyover` → FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Tests, `pnpm typecheck`, and `client-imports.test.ts` pass. Commit: `feat(core): camera path, duration and photo order for the flyover`.

### Task 3: 3D flyover on the trail map

**Files:**
- Create: `apps/web/components/trail/flyover.ts`, `apps/web/e2e/flyover.spec.ts`
- Modify: `apps/web/components/trail-map.tsx`, `apps/web/app/(app)/trails/[slug]/page.tsx` (labels, `id="route-words"` on the details), `apps/web/app/globals.css`, `packages/core/src/messages/en-AU.trail.json`

**Interfaces:**
- Consumes: Task 2 (`FLYOVER`, `flyoverPath`, `flyoverDurationS`, `cameraAt`).
- Produces:
  - `type TourLabels = { flyover: string; photoTour: string; play: string; pause: string; stop: string; progress: string /* "{done} of {total}" */; routeInWords: string; still: string; playing: string; paused: string; finished: string; photo: string /* "Photo {n} of {total}" */; previous: string; next: string; close: string }`, passed to `TrailMap` as `tourLabels` from `page.tsx` with `tt(...)`.
  - In `flyover.ts`: `startFlyover(map: maplibregl.Map, opts: { lines: Position[][]; bbox: [number,number,number,number]; lengthM: number; still: boolean; onState: (s: FlyState) => void }): Flight` where `type FlyState = { mode: "playing" | "paused" | "finished" | "still"; distM: number }` and `type Flight = { play(): void; pause(): void; stop(): void }`. `stop()` turns terrain off (`setTerrain(null)`), sets pitch and bearing back to 0 and fits `bbox` with the map's existing padding, without animation when `still`.
  - The map node gets `data-tour` = `off` | `playing` | `paused` | `finished` | `still` (for tests).
- [ ] **Step 1: Strings** (exact copy): "3D flyover", "Photo tour", "Play", "Pause", "Stop", "{done} of {total}", "Route in words", "Reduced motion is on, so this is a still 3D view of the route.", "Flyover playing.", "Flyover paused.", "Flyover finished.", "Photo {n} of {total}", "Previous photo", "Next photo", "Close photo tour".
- [ ] **Step 2: Failing e2e** (`flyover.spec.ts`, fixture trail, `serviceWorkers: "block"`; tiles may fail from localhost, which must not matter):
  - `flyover plays and stops`: tap "3D flyover" → `data-tour="playing"`, the status says "Flyover playing.", the bar has Pause, Stop and "Route in words"; Pause → `paused` and "Flyover paused."; Stop → `off`, the "3D flyover" button is back and focused.
  - `Escape stops` and returns focus.
  - `dragging pauses` (Review Focus 3): drag the canvas while playing → `paused`; the readout doesn't go back to 0 after Play.
  - `theme change stops the flyover` (Review Focus 4): toggle the theme → `off`, no bar.
  - `reduced motion shows a still 3D view` (Review Focus 5): `page.emulateMedia({ reducedMotion: "reduce" })` → `still`, the note shows, no Pause; the map's `data-center` is the same after 1 s (Explore already sets `data-center` on `moveend`; Task 3 sets it in trail mode too).
  - `Route in words` opens the details and focuses its summary.
  - `first-load stays lean`: on page load, no request for a chunk containing `startFlyover` (check by URL list before the tap vs after: the tap adds at least one new script request).
  - axe: no serious violations with the bar showing.
- [ ] **Step 3:** `pnpm build && pnpm e2e flyover` → FAIL.
- [ ] **Step 4: Implement.** Buttons in `.map-modes` (bottom-left over the map, hidden while offline or before `ready`). First tap: `const { startFlyover } = await import("./trail/flyover")`; `still` from `matchMedia` at that moment. The loop advances elapsed time only while playing, uses `cameraAt(path, elapsed / duration)`, and calls `jumpTo({ center, bearing, pitch, zoom })`; `finished` at the end with the camera left where it is. Pause on `dragstart`, `zoomstart` with an `originalEvent`, `wheel`, `keydown` on the canvas, and on `visibilitychange` to hidden. Stop on `themechange` (before `setStyle`), on `offline`, on Escape, and on unmount. Throttle the readout to one update per 250 ms.
- [ ] **Step 5:** e2e pass; `pnpm test`, `pnpm typecheck`, `pnpm lint`. Look at it in the browser preview on a real trail with terrain (production tiles answer only on our domains, so if terrain tiles fail locally, check on the PR preview deploy and say so). Measure first-load JS on the trail page: ≤ baseline + 0.3 kB. Commit: `feat(web): 3D flyover along the route, loaded on tap, with a still view for reduced motion`.

### Task 4: Photo tour

**Files:**
- Modify: `apps/web/components/trail-map.tsx`, `apps/web/components/trail/flyover.ts`, `apps/web/app/(app)/trails/[slug]/page.tsx` (pass the photos as `Photo & { at }`), `apps/web/app/globals.css`, `apps/web/e2e/flyover.spec.ts`

**Interfaces:**
- Consumes: Task 2 `tourOrder`, `FLYOVER.tourPitch/tourZoom`; Task 3 `TourLabels`, the bar and status line; `PhotoCredit`.
- Produces: `showPhoto(map: maplibregl.Map, at: Position, still: boolean): void` in `flyover.ts` (terrain on, `flyTo` or, when `still`, `jumpTo` to the photo at tour pitch and zoom); the tour's `stop` reuses the flyover's restore. The "Photo tour" button shows only when the trail has **2 or more** photos.
- [ ] **Step 1: Failing e2e** (skips with the carousel's message when no trail has 2+ photos): the button shows; tap → card with the first photo along the route, its title, the credit link, "Photo 1 of N", Previous disabled; Next → "Photo 2 of N" and the status says "Photo 2 of N: {title}."; Close and Escape → `data-tour="off"`, focus back on "Photo tour"; on the fixture trail (no photos) there is no "Photo tour" button.
- [ ] **Step 2:** Run → FAIL (or skip, plus the no-button check failing).
- [ ] **Step 3:** Implement. The card is HTML beside the canvas (not a MapLibre popup), `<img>` with `alt` = title, `loading="eager"`, width and height set so nothing shifts. The highlighted photo pin uses the existing `trail-photos` layer with a filter on the index.
- [ ] **Step 4:** e2e, unit, typecheck, lint pass. Commit: `feat(web): photo tour that steps through a trail's photos along the route`.

### Task 5: Hallway-test kit, SPEC and perf doc

**Files:**
- Create: `docs/hallway-test/script.md`, `docs/hallway-test/results-template.md`
- Modify: `docs/SPEC.md`, `docs/perf/2026-11-28-m2-baseline.md`

- [ ] **Step 1: Script (one page).** Who counts (never seen or heard of the app; not a developer on it); what you need (their own phone or a test phone on mobile data, a private tab, a timer, the results sheet); what to say, word for word: "This is a website I'm testing, not you. Please think out loud." Task A: show the home page for 5 seconds, hide it, ask "What is this, and who is it for?" Pass: their words cover "finding walks or trails" (free, offline or open are a bonus, not needed). Task B: "Open a trail near you." Timer starts on "go" and stops when a trail page is open; pass: a trail page is open in under 30 s and the trail is near them (starts within about an hour's travel of where they are, the tester's judgement; ask "Is that near you?" if unsure); no hints, don't touch the phone. Then three follow-up questions (what confused you, what did you expect to find, would you use it on a walk). What not to do (no leading, no explaining, no helping). Privacy: first names or "P1–P5" only, no recordings without a yes. Pass for SPEC: "what it is" is judged from the 5-second look and the 30 seconds is the time to open a trail near them; all 5 pass both tasks; if not, write what tripped them and fix before ticking.
- [ ] **Step 2: Results template:** date, app version (commit), device per person; a table P1–P5 × (Task A words, pass/fail; Task B seconds, pass/fail; where they hesitated); a "patterns" section; "decision: tick / fix first".
- [ ] **Step 3: SPEC.**
  - Feature inventory 2: tick "3D flyover preview (terrain) and photo tour" with "(M2 plan 6, 1 Dec 2026; the photo tour is built but can't be seen until a trail has 2+ picked photos)".
  - Move the deferred items, as the design's scope table says, into checks: M3 (ratings and the two rating sorts, rating on cards and the filter, reviews and the AI summary, save to a list, report a problem, community condition reports and descriptions), M4 (personal time estimate, start navigation, FIT export, popular times, community heatmap), M5 (download for offline on cards and the trail page), M6 (customise route), M7 (shade filter, revisit with tree cover data). One check line per milestone, worded "Explore and trail page items moved from M2: …".
  - M2 acceptance: rewrite "Place search … through our own Photon index" to the decided built-in place list and tick it; tick "Every element in the Feature inventory…" with "(read as everything that works without accounts, recordings or offline storage; the rest moved to M3–M7 checks)"; tick "server-rendered…" and "Lighthouse 95+" only if Task 3's measurement shows 95+ on home, Explore and trail (home was 79 at baseline: if it's still under 95, leave it unticked and say why); leave the alerts check and the hallway check unticked (both need a person).
  - Models in use: the flyover values from Global Constraints. Decisions made: "Flyover and photo tour load on tap; reduced motion gets a still 3D view; photo tour needs 2+ photos (1 Dec 2026)".
- [ ] **Step 4: Perf doc:** "After M2 plan 6" with the trail page before and after (and home, Explore, for the Lighthouse check).
- [ ] **Step 5:** `node docs/mockups/check.mjs`, then commit: `docs: hallway-test kit, M2 SPEC ticks and deferred items moved to M3–M7`.

### Task 6: Reviews and PR

- [ ] **Step 1:** code-simplifier on the changed code, web-design-guidelines on the map controls and photo card, `/code-review`. Fix what they find; list each one's findings in the PR.
- [ ] **Step 2:** Gate: `pnpm build`, `pnpm typecheck`, `pnpm lint`, `pnpm test`, `pnpm e2e`.
- [ ] **Step 3:** Ask the maintainer before pushing. PR body: what it does, $0 cost, first-load numbers, the "Needs a person" list. Post `@coderabbitai review`; fix findings until CI is green.

## Needs a person (the maintainer)

1. **Run the hallway test** with 5 people using `docs/hallway-test/`, then tick the M2 check (or fix what tripped them first).
2. **Pick photos** for a few trails (`pnpm data:photos`, then `--apply`), so the carousel and photo tour can be seen and their skipped e2e tests run.
3. **Look at the flyover on the PR preview or trailaroo.com** on a phone, because terrain tiles only load on our own domains.
4. Still open from plan 5: the Railway cron service, R2 token, Sentry, and the NPWS email.
