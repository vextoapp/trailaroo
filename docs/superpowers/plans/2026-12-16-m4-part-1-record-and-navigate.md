# M4 part 1: record and navigate, up to the real-hike test — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A hiker can record a hike on the web app with no lost points, save it privately to their account as they go, follow a trail with an off-route alert, and repair gaps, ready for the maintainer's real-hike test (design step 5).

**Architecture:** Pure recording and navigation maths lives in `@trailaroo/core` (shared by phone and server). The phone keeps every point in its own IndexedDB database the moment it arrives, and a module-level recorder keeps GPS running across in-app navigation. Points go to the API in chunks through the existing outbox. The API stores them owner-only in Postgres/PostGIS and builds the final track and stats when the hike is finished.

**Tech Stack:** Next.js 16 App Router, React 19, Dexie 4 (IndexedDB), MapLibre GL 5 + PMTiles, Hono + `@hono/zod-openapi`, Drizzle + PostGIS (PGlite in tests), Vitest, Playwright, `@markw65/fit-file-writer` (MIT), `fit-file-parser` (MIT, tests only), `sharp`, `pmtiles`.

**Spec:** `docs/superpowers/specs/2026-12-16-m4-record-and-navigate-design.md` (design steps 1–4). Read with `docs/SPEC.md` (PWA platform realities, Outdoor safety, Privacy, Data model, Acceptance checks > M4) and the repo `CLAUDE.md`.

**Not in this plan (part 2, written after the real-hike test):** personal pace, FIT for trails, privacy zones, the contribute question and setting, popular times, the heatmap, the accuracy check, and photos taken during a hike. Their mock-ups are drawn in part 2 too, so nothing gets approved before the hike test can change it.

## Global Constraints

- All GPS goes through `LocationSource` in `apps/web/lib/location.ts`. Nothing else calls `navigator.geolocation`.
- Geometry EPSG:4326; distances in metres; durations in seconds; timestamps are epoch milliseconds; format at the edge (`formatDistance`, `formatDuration`).
- Every client write goes through the outbox (`apps/web/lib/outbox.ts`) with an idempotency key. IDs are UUIDv7, made on the phone (`uuid` v7).
- Zod at every boundary; TypeScript strict; no `any`.
- All user-facing strings through i18n. Recording strings live in a new catalogue `packages/core/src/messages/en-AU.record.json`, read through `packages/core/src/record-i18n.ts` (`rt`), imported only by lazily loaded record code, never by first-load code.
- Under 200 KB first-load JS excluding MapLibre on every existing route. The recorder, Dexie and the record catalogue load only on `/record`, `/activities/[id]` and the You page's logbook chunk.
- WCAG 2.2 AA: live stats, progress and gaps as text; the off-route banner is `role="status"` `aria-live="polite"` and never moves focus. Tap targets on the record screen use `--tap-trail`. axe passes on every new screen.
- Recordings are private: every activity route checks the owner and answers 404 (never 403) for anyone else's activity. Every response from these routes is `private, no-store` (the app's default).
- No third-party calls on the trail: no new external hosts. Terrain for climb comes from our R2 (`TERRAIN_URL`), never Mapterhorn's public server.
- Presets (design > Location), verbatim:

  | Family | Auto-pause below | Glitch speed | Main stat | Sampling |
  | --- | --- | --- | --- | --- |
  | On foot | 1 km/h | 10 m/s | Pace | Every fix |
  | Technical on foot | Off | 10 m/s | Time | Every fix |
  | Bike | 3 km/h | 25 m/s | Speed | Every fix |
  | Vehicle | Off | 60 m/s | Speed, drive time | One fix in 5 |
  | Snow | 1 km/h (snowshoe), off for skiing | 40 m/s | Speed and descent (snowshoe: pace) | Every fix |
  | Water and camp | Off | 10 m/s | Paddle speed | One fix in 5 |

  Off-route alerts default on for foot, bike and snowshoe; off for the rest.
- Fix filter: accuracy worse than 50 m is kept but not counted for distance; jumps faster than the glitch speed are dropped; the first fix waits for accuracy within 30 m or 20 s, whichever comes first. Battery saver keeps one fix in 5.
- Auto-pause after 30 s below the family's speed; resumes on the next fix above it.
- Gap: more than 60 s with no fix while recording and not paused, or any time the page was hidden.
- Live climb: GPS altitude with 10 m hysteresis (`climb(elevs, 10)`). Final climb: terrain along the track with the trail pipeline's hysteresis (`climb(elevs)`, default 5 m); otherwise GPS climb, and the summary says which.
- Upload: a chunk every 2 minutes or 120 points, whichever first, when signed in.
- Off-route: fires when 2 fixes in a row, each with accuracy within 20 m, are more than 25 m from the trail; clears when 1 fix is within 15 m.
- Projection window: 300 m behind to 500 m ahead of the last projected position.
- Gap repair "follow the trail" only when following a trail and both gap ends are within 50 m of it.
- Expected extra running cost of this plan: US$0 (no new services; R2 reads within the free tier).

## Review Focus

1. **The OS kills the tab mid-hike, or the person reloads.** Every point already received is still there after reload, the recording resumes by itself, and the time away shows as a gap. Pinned in Task 4 (unit) and Task 6 (e2e).
2. **Fixes arrive out of order or repeated** (Android hands back a cached fix with the same or an older time). They're ignored and never counted twice. Pinned in Task 2.
3. **Two tabs of the app are open while recording.** Only one tab records; the other says the recording is running in another tab and doesn't start a second GPS watch writing the same sequence numbers. Pinned in Task 4.
4. **The sign-in session expires mid-hike.** The outbox gets 401s, points stay on the phone, and after signing in again everything uploads exactly once. Pinned in Task 10.
5. **A very long recording** (12 hours, about 43,200 points). Stats stay under 200 ms on the phone; the server's finish inserts and reads in batches and finishes under 10 s on PGlite. Pinned in Task 2 and Task 8.

## Decisions made while planning (each is a builder's call the design left open; record them in SPEC in Task 15)

- **FIT library:** `@markw65/fit-file-writer` (MIT). Garmin's `@garmin/fitsdk` was the design's first choice, but its licence grants a "non-sublicensable … license … for Licensee's internal business purposes", which doesn't fit an AGPL public repo.
- **Phone storage:** recordings get their own IndexedDB database, `trailaroo-rec`, not a new version of `trailaroo`. The outbox opens `trailaroo` at version 1 by itself, and two Dexie instances declaring different versions of one database block each other.
- **Point identity:** each point carries its own sequence number from the phone, and the server's primary key is `(activity_id, seq)`. Chunks are just `{ points }`, so a replayed chunk with different boundaries can never duplicate a point. (The design had a chunk `seq` plus an index in the chunk.)
- **Track geometry:** `geometry(MultiLineStringZ, 4326)`, one piece per stretch between unrepaired gaps and manual pauses, so an unrepaired gap is never drawn or counted as a straight line. (SPEC > Data model says `LineStringZ`; Task 15 updates it.)
- **Fix time:** a fix's `t` is `Date.now()` when the browser hands it over, not `position.timestamp`, so a stale cached fix can't be filed in the past, and Playwright's fake clock drives time in e2e.
- **e2e GPS:** Playwright's own geolocation emulation (`context.setGeolocation`) with the page clock, so tests exercise the real browser source. The replay source is for the dev server only (`/record?gps=replay`, not in production builds).
- **The 20th activity:** horse riding isn't in SPEC's family table. It records with the Bike preset (3 km/h auto-pause, 25 m/s glitch, speed), with off-route alerts on.
- **Choosing a trail to follow:** `/record?trail=<slug>`, opened by a "Start this trail" link on the trail page. The ready screen's "Follow a trail" row links to Explore. No separate picker on the record screen. The link is pulled forward from design step 6 because it's the cheapest way in.
- **Waypoints** are stored as a `waypoints` jsonb array on the activity and sent with Finish.
- **Activity routes:** `/v1/activities/{id}/gpx` and `/v1/activities/{id}/fit` (Hono can't match a `.gpx` suffix on a param cleanly).
- **Deleting:** `DELETE /v1/activities/{id}` and account deletion remove the points and the track at once and keep only a tombstone row (id, owner, `deleted_at`), so a late outbox replay of the create can't bring the activity back (it gets 410).
- **Summary after Finish** is a state of the record screen, not a navigation, so finishing offline still shows it. `/activities/[id]` is the logbook's page for an activity.

---

## PR 1: mock-ups

### Task 1: Mock-ups for the part-1 screens

**Files:**
- Modify: `docs/mockups/record.html`, `docs/mockups/profile.html`, `docs/mockups/trail.html`, `docs/mockups/index.html`
- Create: `docs/mockups/summary.html`

Use the frontend-design skill. Keep the existing look (tokens.css, mockups.css); this extends it, it doesn't restyle it.

- [ ] **Step 1: Update `record.html`.**
  - Hide the "Tell someone my plan" and "Share live location" rows (M7). Remove them; don't leave disabled rows.
  - Ready screen: activity picker (all 20 activities grouped by the six families), "Follow a trail" row (shows the trail when opened with one, else a link to Explore), switches for Auto-pause (only for families that have it), Battery saver (copy: "Keeps one GPS reading in five. Off-route alerts may come up to about 35 m off."), Wrong-turn alerts (copy: "Sound and a banner if you're 30 m off the trail."). The one-screen "Keep the app open" notice. A "Screen may lock" note for browsers without Wake Lock. A "Recording in another tab" state.
  - Recording: auto-paused state ("Paused: not moving"), progress when following (done, to go, time to go, "Back before sunset" / "About 40 min after sunset"), live stats panel as text, gap drawn dashed on the map, "Route back to trail" and "Back to start" with distance and bearing, Waypoint button, "Recording" dot on the nav's Record item.
  - Off route: banner "You're 40 m off the trail" with direction, "I'm going this way on purpose".
  - Emergency sheet: add the decimal and degrees-minutes-seconds position with accuracy, nearest road access, "Send my position by text".
- [ ] **Step 2: Create `summary.html`** (the screen after Finish): name field, activity type, time, moving time, distance with "estimated" distance shown apart, climb and descent with "From the terrain map" or "From GPS, approximate", elevation profile, splits table, map with gaps dashed, each gap with "Follow the trail" / "Straight line" / "Leave the gap", "Only you can see this", status line ("Saved to your account" / "Uploading 3 pieces" / "Sign in to save this hike"), GPX and FIT download buttons, Delete.
- [ ] **Step 3: Logbook on `profile.html` (You):** a "Logbook" section, newest first, each row date, trail (or activity name), distance and time; local unsaved hikes tagged "On this phone, not saved yet". Text-first list (reuse activity.html's logbook row look).
- [ ] **Step 4: `trail.html`:** a "Start this trail" button next to the existing actions.
- [ ] **Step 5: Link `summary.html` from `index.html`, then run the checks.**

Run: `node docs/mockups/check.mjs`
Expected: no failures (contrast, no external calls, links).

- [ ] **Step 6: Commit.**

```bash
git add docs/mockups
git commit -m "docs(mockups): M4 record, summary, logbook and start-this-trail"
```

- [ ] **Step 7: PR checkpoint and STOP.** Ask the maintainer to push, open the PR (post `@coderabbitai review`) and approve the mock-ups (CLAUDE.md: mock-ups change first). Don't start Task 2 until they approve. Fold their changes into the mock-ups first.

---

## PR 2: the recorder on the phone (no upload yet)

### Task 2: Recording maths in core

**Files:**
- Create: `packages/core/src/recording.ts`, `packages/core/test/recording.test.ts`, `packages/core/src/messages/en-AU.record.json`, `packages/core/src/record-i18n.ts`
- Modify: `packages/core/package.json` (exports `./recording`, `./record-i18n`)

**Interfaces:**
- Produces (all from `@trailaroo/core/recording`):

```ts
export const ACTIVITIES = ["hiking","walking","running","trail-running","backpacking","bird-watching","rock-climbing","via-ferrata","mountain-biking","road-biking","bike-touring","horse-riding","off-road-driving","scenic-driving","skiing","cross-country-skiing","snowshoeing","paddle-sports","fishing","camping"] as const;
export type Activity = (typeof ACTIVITIES)[number];
export const activitySchema: z.ZodEnum<...>; // z.enum(ACTIVITIES)
export type RecordFamily = "foot" | "technical" | "bike" | "vehicle" | "snow" | "water";
export type Preset = { family: RecordFamily; autoPauseKmh: number | null; glitchMps: number; keepEvery: 1 | 5; offRouteDefault: boolean; mainStat: "pace" | "time" | "speed" };
export function presetFor(activity: Activity): Preset;

export type Fix = { t: number; lon: number; lat: number; ele: number | null; accuracy: number; speed: number | null; heading: number | null };
export type Point = { seq: number; t: number; lon: number; lat: number; ele: number | null; accuracy: number; speed: number | null };
export type Span = { from: number; to: number };
export type GapRepair = "trail" | "straight" | "none";
export type Gap = { from: number; to: number; fromAt: Position; toAt: Position; repair?: GapRepair; addedM?: number };
export const spanSchema, gapSchema, pointTupleSchema; // Zod; pointTupleSchema = [seq, t, lon, lat, ele|null, accuracy, speed|null]

export type FilterState = { firstSeenAt?: number; last?: Fix; started: boolean; sinceKept: number };
export function filterFix(state: FilterState, fix: Fix, preset: Preset, batterySaver: boolean): { state: FilterState; keep: boolean };
export const countsForDistance = (accuracy: number) => accuracy <= 50;

export type AutoPauseState = { slowSince?: number; paused: boolean };
export function autoPause(state: AutoPauseState, fix: Fix, prev: Fix | undefined, kmh: number | null): AutoPauseState;
export const GAP_MS = 60_000;
export const isGap = (prevT: number, t: number) => t - prevT > GAP_MS;

export type TrackStats = { distanceM: number; estimatedM: number; durationS: number; movingS: number; gainM: number; lossM: number };
export function trackStats(points: Point[], o: { startedAt: number; endedAt: number; pauses: Span[]; autoPauses: Span[]; gaps: Gap[] }): TrackStats;
export function pieces(points: Point[], breaks: Span[]): Point[][]; // splits at unrepaired gaps and manual pauses
export function splits(points: Point[], pauses: Span[], unitM?: number): { n: number; timeS: number; gainM: number }[];
export function recentPaceSPerKm(points: Point[], now: number, windowS?: number): number | null; // default 300 s
```

Distance sums consecutive points that both count for distance, inside one piece (`pieces`), so it never bridges a manual pause or an unrepaired gap; it does bridge an auto-pause. `estimatedM` is the sum of `addedM` of repaired gaps. Moving time is duration minus manual pauses and auto-pauses. Live climb uses `climb(eles, 10)` from `./elevation`.

- [ ] **Step 1: Write the failing tests** in `packages/core/test/recording.test.ts`:

```ts
it("gives every activity its family preset", () => {
  expect(ACTIVITIES).toHaveLength(20);
  expect(presetFor("hiking")).toMatchObject({ family: "foot", autoPauseKmh: 1, glitchMps: 10, keepEvery: 1, offRouteDefault: true, mainStat: "pace" });
  expect(presetFor("via-ferrata")).toMatchObject({ family: "technical", autoPauseKmh: null, mainStat: "time", offRouteDefault: false });
  expect(presetFor("mountain-biking")).toMatchObject({ family: "bike", autoPauseKmh: 3, glitchMps: 25, offRouteDefault: true });
  expect(presetFor("horse-riding")).toMatchObject({ family: "bike", autoPauseKmh: 3 });
  expect(presetFor("scenic-driving")).toMatchObject({ family: "vehicle", glitchMps: 60, keepEvery: 5, offRouteDefault: false });
  expect(presetFor("snowshoeing")).toMatchObject({ family: "snow", autoPauseKmh: 1, mainStat: "pace", offRouteDefault: true });
  expect(presetFor("skiing")).toMatchObject({ family: "snow", autoPauseKmh: null, glitchMps: 40, mainStat: "speed", offRouteDefault: false });
  expect(presetFor("fishing")).toMatchObject({ family: "water", keepEvery: 5, glitchMps: 10 });
});
it("waits for a first fix within 30 m, or 20 s", () => { /* accuracy 60 at t0 → keep false; accuracy 25 at t0+5s → keep true; separate run: accuracy 60 at t0, 60 at t0+20_001 → keep true */ });
it("drops a jump faster than the glitch speed and keeps the next real fix", () => { /* hiking: 100 m in 1 s → keep false; then 1.4 m from the last kept fix in 1 s → keep true */ });
it("ignores a fix that isn't newer than the last kept one", () => { /* same t → false; older t → false */ });
it("keeps one fix in five in battery saver and for vehicle and water", () => { /* 10 fixes → 2 kept */ });
it("auto-pauses after 30 s slower than the family speed and resumes on the next faster fix", () => { /* hiking at 0.5 km/h: paused false at 29 s, true at 31 s; one fix at 4 km/h → false */ });
it("counts distance only from fixes within 50 m accuracy, and never across a manual pause or an unrepaired gap", () => {
  // 3 straight 100 m legs; leg 2 ends at an accuracy-80 fix → distance 100 (legs 2 and 3 both touch it);
  // a manual pause between legs 1 and 2 on clean fixes → 200; a gap repaired with addedM 100 → estimatedM 100, distanceM unchanged.
});
it("leaves paused and auto-paused time out of moving time", () => { /* duration 3600, pauses 600, autoPauses 300 → movingS 2700 */ });
it("finds gaps longer than 60 s", () => { expect(isGap(0, 60_000)).toBe(false); expect(isGap(0, 60_001)).toBe(true); });
it("makes one split per km with its moving time", () => { /* 2.5 km at 1 m/s → 3 splits, first two timeS 1000 */ });
it("gives the last 5 minutes' pace", () => { /* 600 s at 1 m/s → recentPaceSPerKm ≈ 1000 */ });
it("works out a 12-hour hike's stats in under 200 ms", () => {
  const points = Array.from({ length: 43_200 }, (_, i) => ({ seq: i, t: i * 1000, lon: 149 + i * 1e-5, lat: -35.3, ele: 600, accuracy: 5, speed: 1 }));
  const t0 = performance.now();
  trackStats(points, { startedAt: 0, endedAt: 43_200_000, pauses: [], autoPauses: [], gaps: [] });
  expect(performance.now() - t0).toBeLessThan(200);
});
```

- [ ] **Step 2: Run to verify they fail.** Run: `pnpm --filter @trailaroo/core test -- recording` Expected: FAIL, "Cannot find module '../src/recording'".
- [ ] **Step 3: Implement `packages/core/src/recording.ts`** with the signatures above, using `distanceM` from `./geo` and `climb` from `./elevation`. Create `en-AU.record.json` (start with the activity names, `record.activity.<id>`, and the strings Tasks 5–14 name) and `record-i18n.ts` exporting `rt = translator({ ...enAU, ...enAURecord })` and `type RecordMessageKey`, the same way `trail-i18n.ts` does. Add both to `package.json` exports.
- [ ] **Step 4: Run the tests.** Run: `pnpm --filter @trailaroo/core test` Expected: PASS, including `client-imports.test.ts` (recording.ts must not be re-exported from `client.ts`).
- [ ] **Step 5: Commit.** `git commit -m "feat(core): recording presets, fix filter, auto-pause, gaps and stats"`

### Task 3: `LocationSource.watch`, the browser source and the replay source

**Files:**
- Modify: `apps/web/lib/location.ts`
- Create: `apps/web/lib/replay-location.ts`, `apps/web/lib/replay-location.test.ts`, `apps/web/e2e/gps.ts`, `apps/web/e2e/gps.spec.ts`

**Interfaces:**
- Consumes: `Fix` from `@trailaroo/core/recording`.
- Produces:

```ts
// location.ts
export interface LocationSource {
  current(): Promise<Position>;
  watch(onFix: (fix: Fix) => void, onError: (e: LocationError) => void): () => void;
}
// browserLocation.watch: watchPosition, { enableHighAccuracy: true, maximumAge: 0, timeout: 30_000 }, no rounding,
// t = Date.now(), altitude/speed/heading null when the browser gives null. A TIMEOUT error is not passed on (GPS can be slow under trees).
// replay-location.ts
export function replaySource(track: Position[], o?: { speedMps?: number; everyMs?: number; accuracy?: number; now?: () => number; timers?: Pick<typeof globalThis, "setInterval" | "clearInterval"> }): LocationSource;
// e2e/gps.ts
export async function startGps(context: BrowserContext, page: Page, at: Position): Promise<void>; // grantPermissions + setGeolocation + page.clock.install()
export async function walk(context: BrowserContext, page: Page, path: Position[], o?: { speedMps?: number; accuracy?: number; offsetM?: (i: number) => number }): Promise<Position>; // one fix a second of page-clock time; returns the last position
```

- [ ] **Step 1: Write the failing tests.** `replay-location.test.ts`: with fake timers, a 100 m track at 1 m/s and `everyMs: 1000` emits 101 fixes, the first at the track's start, the last at its end, with `t` increasing by 1000. `gps.spec.ts`: on `/record` (an empty page is enough for now: create `app/(app)/record/page.tsx` rendering an `h1` and a test-only `<output data-testid="fix">` that the dev build doesn't need; remove it in Task 5), `walk` 10 fixes and assert the page received 10 fixes with increasing `t`. This also proves Chromium fires `watchPosition` on `setGeolocation`.
- [ ] **Step 2: Run to verify they fail.** Run: `pnpm --filter @trailaroo/web test -- replay` and `pnpm --filter @trailaroo/web e2e -- gps.spec.ts --project=desktop`. Expected: FAIL (module missing; page missing).
- [ ] **Step 3: Implement.** If the e2e shows `watchPosition` does not fire on `setGeolocation` updates, stop and ledger a ruling: e2e uses the replay source through `?gps=replay` in the e2e build instead, and Tasks 6, 11 and 13 drive it.
- [ ] **Step 4: Run the tests.** Expected: PASS.
- [ ] **Step 5: Commit.** `git commit -m "feat(web): watch GPS through LocationSource, with a replay source for dev"`

### Task 4: The recorder and its phone database

**Files:**
- Create: `apps/web/lib/recorder/db.ts`, `apps/web/lib/recorder/recorder.ts`, `apps/web/lib/recorder/recorder.test.ts`

**Interfaces:**
- Consumes: Task 2 (`filterFix`, `autoPause`, `isGap`, `presetFor`, `trackStats`, `Fix`, `Point`, `Span`, `Gap`), Task 3 (`LocationSource`), `FollowTrail` from Task 13 (declare the type in `@trailaroo/core/navigation` now as `export type FollowTrail = { slug: string; name: string; lines: Position[][]; lengthM: number; routeType: "loop" | "one-way"; start: Position }` and fill the module in Task 13).
- Produces:

```ts
// db.ts — IndexedDB database "trailaroo-rec", version 1:
//   recordings: "id, state"   points: "[recordingId+seq], recordingId"   waypoints: "id, recordingId"
export type RecordingState = "recording" | "paused" | "finished";
export type Recording = {
  id: string; activity: Activity; trail?: FollowTrail; state: RecordingState;
  startedAt: number; endedAt?: number; pauses: Span[]; autoPauses: Span[]; gaps: Gap[];
  lastFixAt?: number; nextSeq: number; hiddenSince?: number;
  batterySaver: boolean; autoPauseOn: boolean; offRouteOn: boolean; name?: string; note?: string;
  upload: { created: boolean; sentSeq: number; finishQueued: boolean; saved: boolean }; // used from Task 10
};
export type StoredPoint = Point & { recordingId: string };
export type Waypoint = { id: string; recordingId: string; t: number; lon: number; lat: number; name?: string };
export function openRecorderDb(o?: { dexie?: DexieOptions; name?: string }): RecorderDb;

// recorder.ts
export type LiveSnapshot = { recording: Recording | undefined; lastFix?: Fix; stats?: TrackStats; autoPaused: boolean; elsewhere: boolean; storageFull: boolean };
export type RecorderEvent = { type: "point"; recording: Recording; point: Point } | { type: "started" | "finished"; recording: Recording };
export function createRecorder(d: { db: RecorderDb; source: LocationSource; now?: () => number; lock?: (name: string, fn: () => Promise<void>) => Promise<boolean> }): {
  resume(): Promise<Recording | undefined>;  // on load: finds the unfinished recording, adds a gap from lastFixAt to now, restarts the watch
  start(o: { activity: Activity; trail?: FollowTrail; batterySaver: boolean; autoPauseOn: boolean; offRouteOn: boolean }): Promise<Recording>; // returns the active one if there is one
  pause(): Promise<void>; unpause(): Promise<void>; finish(): Promise<Recording>; discard(id: string): Promise<void>;
  addWaypoint(name?: string): Promise<Waypoint | undefined>;
  update(id: string, patch: Partial<Pick<Recording, "name" | "note" | "activity" | "gaps">>): Promise<Recording>;
  pageHidden(): void; pageVisible(): void;
  points(id: string): Promise<Point[]>;
  subscribe(l: (s: LiveSnapshot) => void): () => void;
  on(l: (e: RecorderEvent) => void): () => void;
};
export function recorder(): ReturnType<typeof createRecorder>; // the app's one recorder (browserLocation, navigator.locks), like outbox()
```

Each kept fix is written to `points` (with the recording's `nextSeq`, then `nextSeq + 1` saved in the same Dexie transaction) before anything else is told about it. The default `lock` uses `navigator.locks.request("trailaroo-recorder", { ifAvailable: true }, …)`; when it isn't granted, the snapshot has `elsewhere: true` and no watch starts. A failed write with `QuotaExceededError` sets `storageFull: true` and stops the watch.

- [ ] **Step 1: Write the failing tests** (fake-indexeddb, a fake source whose `emit(fix)` calls `onFix`, a fake clock, a fake `lock`):

```ts
it("writes each kept fix with the next sequence number, before telling anyone", ...);
it("resumes an unfinished recording after a reload, keeps every point and adds a gap for the time away", async () => {
  // start, emit 50 fixes 1 s apart, drop the recorder (no finish), advance 120 s,
  // new recorder on the same db: resume() → state "recording", points(id).length === 50,
  // gaps[0] = { from: t of fix 50, to: now }, and the next fix gets seq 50
});
it("adds a gap when a fix comes more than 60 s after the last, and when the page was hidden", ...);
it("records manual pauses, and auto-pauses only when auto-pause is on", ...);
it("starts only one recording at a time", ...); // second start() returns the first
it("lets only one tab record", async () => { /* lock returns false → snapshot.elsewhere true, source.watch never called */ });
it("stops and says so when phone storage is full", ...); // db.points.add rejects with a QuotaExceededError
it("finishes: stops the watch, sets endedAt and state finished, closes an open pause", ...);
```

- [ ] **Step 2: Run to verify they fail.** Run: `pnpm --filter @trailaroo/web test -- recorder` Expected: FAIL.
- [ ] **Step 3: Implement `db.ts` and `recorder.ts`.**
- [ ] **Step 4: Run the tests.** Expected: PASS.
- [ ] **Step 5: Commit.** `git commit -m "feat(web): recorder that keeps every point on the phone and survives reloads"`

### Task 5: The record screen

**Files:**
- Create: `apps/web/components/map/basemap.ts`, `apps/web/app/(app)/record/page.tsx`, `apps/web/components/record/record-screen.tsx`, `apps/web/components/record/lazy-record.tsx`, `apps/web/components/record/record-map.tsx`, `apps/web/components/record/live-stats.tsx`, `apps/web/components/record/ready-panel.tsx`, `apps/web/components/record/pocket-screen.tsx`, `apps/web/lib/recorder/wake-lock.ts`, `apps/web/lib/recorder/battery.ts`
- Modify: `apps/web/components/trail-map.tsx` (use `basemap.ts`; no behaviour change), `apps/web/components/header.tsx` (Record link, "Recording" dot), `packages/core/src/messages/en-AU.json` (`nav.record`, `nav.recording`)

**Interfaces:**
- Consumes: Task 4 (`recorder()`, `LiveSnapshot`), Task 2 (`presetFor`, `ACTIVITIES`, `recentPaceSPerKm`, `rt`).
- Produces:

```ts
// components/map/basemap.ts (moved out of trail-map.tsx unchanged)
export function ensureProtocol(): void;
export const cssVar: (name: string) => string;
export const themeNow: () => "dark" | "light";
export function basemapStyle(): Pick<StyleSpecification, "version" | "glyphs" | "sprite" | "sources"> & { below: LayerSpecification[]; labels: LayerSpecification[] }; // basemap + terrain sources, the non-symbol layers + hillshade, and the label layers
// wake-lock.ts
export function keepAwake(): { supported: boolean; release(): void }; // re-requests on visibilitychange
// battery.ts
export function watchBattery(on: (b: { level: number; hoursLeft: number | null }) => void): () => void; // no-op where navigator.getBattery is missing; hoursLeft after 10 min of readings
// record-map.tsx (lazy, ssr false)
export default function RecordMap(p: { trail?: FollowTrail; points: Position[]; gaps: Gap[]; here?: Fix; followMe: boolean }): JSX.Element;
```

`/record` is a server component that renders `<LazyRecord />` (a `next/dynamic` import with `ssr: false`), so recorder code and Dexie load only here. The screen subscribes to `recorder()`, calls `resume()` on mount, wires `visibilitychange` to `pageHidden`/`pageVisible`, and keeps the screen awake while recording. Navigating to other tabs doesn't stop the recorder: it's a module singleton.

- [ ] **Step 1: Move the basemap code** from `trail-map.tsx` into `basemap.ts`. Run: `pnpm --filter @trailaroo/web e2e -- trail.spec.ts explore.spec.ts flyover.spec.ts` Expected: PASS (no change on existing maps).
- [ ] **Step 2: Build the screen** from the approved `record.html`: ready panel (activity picker, switches with family defaults, "Keep the app open" notice the first time, "Screen may lock" when `keepAwake().supported` is false, "Recording in another tab" when `elsewhere`), recording view (map, live stats text panel with time, moving time, distance, pace or speed by `mainStat`, approximate climb, auto-paused note, Pause/Resume, Waypoint, Finish with a confirm), pocket screen (black, big time and distance, "Tap to show the map"), storage-full banner. Remove the Task 3 test-only output.
- [ ] **Step 3: Check the bundle.** Run: `pnpm --filter @trailaroo/web build` Expected: the build's route table shows every existing route's first-load JS unchanged (within 1 KB) and under 200 KB excluding MapLibre; `/record` may be larger.
- [ ] **Step 4: Commit.** `git commit -m "feat(web): record screen with live stats, pocket screen and wake lock"`

### Task 6: e2e for recording on the phone

**Files:**
- Create: `apps/web/e2e/record.spec.ts`

- [ ] **Step 1: Write the tests** (phone and desktop projects; `startGps` + `walk` from Task 3; a 600 m stretch of the fixture trail's `lines[0]` from `/v1/trails/<FIXTURE_SLUG>`):

```ts
test("records a walk, keeps every point after a reload, and shows the gap", async ({ page, context }) => {
  // goto /record, Start; walk 200 m at 1.4 m/s; read the live distance: within 5% of 200 m
  // reload (page.reload()); walk on 100 m
  // the screen says it's still recording; Finish → summary distance within 5% of 300 m, one gap listed
  // the phone database holds every fix sent (page.evaluate over IndexedDB "trailaroo-rec": points count === fixes sent)
});
test("auto-pauses when you stop, and moving time leaves the stop out", ...); // stand still 60 s of page clock → "Paused: not moving"
test("the record screen passes axe in every state", ...); // ready, recording, pocket, summary
```

- [ ] **Step 2: Run them.** Run: `pnpm --filter @trailaroo/web e2e -- record.spec.ts` Expected: PASS on phone and desktop.
- [ ] **Step 3: Run everything.** Run: `pnpm lint && pnpm typecheck && pnpm test && pnpm e2e` Expected: all PASS.
- [ ] **Step 4: Commit, then PR checkpoint.** `git commit -m "test(web): recording flow with emulated GPS"`. After the finished-feature checks (code-simplifier, web-design-guidelines on the record screen, /code-review), ask the maintainer before pushing and opening PR 2; post `@coderabbitai review`.

---

## PR 3: saved to your account as you go

### Task 7: Activity tables

**Files:**
- Create: `packages/db/src/activities-schema.ts`, migration `packages/db/migrations/0011_activities.sql` (generated)
- Modify: `packages/db/src/schema.ts` (export `geometry4326`, add `"MultiLineStringZ"` to its kinds), `packages/db/src/index.ts` or the schema barrel that exports tables

**Interfaces:**
- Produces: Drizzle tables `activities` and `activityPoints`.

```ts
activities: id uuid pk; userId text not null → user.id on delete cascade; trailId uuid → trails.id (null);
  activity text not null; startedAt, endedAt (timestamptz); durationS, movingS, distanceM, estimatedM, gainM, lossM integer;
  climbSource text enum ["terrain","gps"]; geom geometry(MultiLineStringZ,4326); pauses jsonb not null default '[]';
  autoPauses jsonb not null default '[]'; gaps jsonb not null default '[]'; waypoints jsonb not null default '[]';
  name text; note text; source text not null default 'web'; lastPointAt timestamptz; lastPosition geometry(Point,4326);
  contributes boolean not null default true; visibility text not null default 'private'; license text not null default 'CC-BY-SA-4.0';
  createdAt, updatedAt not null default now(); deletedAt.  Index (userId, startedAt desc).
activityPoints: activityId uuid → activities.id on delete cascade; seq integer; t timestamptz; lon, lat double precision;
  ele real; accuracy real not null; speed real.  Primary key (activityId, seq).
```

- [ ] **Step 1: Write the schema and generate the migration.** Run: `pnpm --filter @trailaroo/db generate` Expected: `migrations/0011_*.sql` creates both tables; rename it `0011_activities.sql` and its journal tag to match the existing naming.
- [ ] **Step 2: Check it applies.** Run: `pnpm --filter @trailaroo/api test -- me.test.ts` Expected: PASS (helpers migrate a fresh PGlite with PostGIS).
- [ ] **Step 3: Commit.** `git commit -m "feat(db): activities and activity points"`

### Task 8: Activity routes

**Files:**
- Create: `apps/api/src/activities/routes.ts`, `apps/api/src/activities/finish.ts`, `apps/api/test/activities.test.ts`
- Modify: `apps/api/src/app.ts` (mount `activityRoutes({ db, terrain })`), `apps/api/src/writes/rate-limit.ts` (`"activity"` kind, `PER_HOUR.activity = 240`), `packages/core/src/api.ts`

**Interfaces:**
- Consumes: Task 2 (`activitySchema`, `pointTupleSchema`, `spanSchema`, `gapSchema`, `trackStats`, `pieces`, `climb`), Task 7 tables, Task 9's `Terrain` (pass `undefined` until Task 9).
- Produces (in `@trailaroo/core/api`):

```ts
export const activityCreateSchema = z.object({ id: z.uuid({ version: "v7" }), activity: activitySchema, trail: z.string().regex(/^[a-z0-9-]+$/).nullable(), startedAt: z.number().int() });
export const activityPointsSchema = z.object({ points: z.array(pointTupleSchema).min(1).max(600) });
export const activityPatchSchema = z.object({ endedAt: z.number().int(), activity: activitySchema, name: z.string().trim().max(80), note: z.string().trim().max(2000),
  pauses: z.array(spanSchema).max(500), autoPauses: z.array(spanSchema).max(5000), gaps: z.array(gapSchema).max(500),
  waypoints: z.array(z.object({ id: z.uuid(), t: z.number().int(), lon: z.number(), lat: z.number(), name: z.string().max(80).optional() })).max(200) }).partial();
export const apiActivitySchema = z.object({ id, activity, trail: z.object({ slug, name }).nullable(), startedAt, endedAt: nullable, durationS, movingS, distanceM, estimatedM, gainM, lossM (nullable numbers),
  climbSource: z.enum(["terrain","gps"]).nullable(), name: nullable, note: nullable, pauses, autoPauses, gaps, waypoints, pointCount: z.number().int() });
export const apiActivityDetailSchema = apiActivitySchema.extend({ points: z.array(z.tuple([z.number(), z.number(), z.number(), z.number().nullable(), z.number()])) }); // [t, lon, lat, ele, accuracy]
export type ApiActivity, ApiActivityDetail;
```

Routes (all `requireUser`; writes `idempotent` then `rateLimit(db, "activity")`):
- `POST /v1/activities` → 201 `ApiActivity`. Same id and owner again → 200 with the existing one. Another owner's id → 404. A deleted id → 410 `{ error: "deleted" }`. Unknown trail slug → `trailId` null.
- `POST /v1/activities/{id}/points` → 200 `{ ok: true, pointCount }`. Insert in batches of 500 with `on conflict do nothing`; update `lastPointAt` and `lastPosition` from the highest `t`. Not yours → 404; deleted → 410.
- `PATCH /v1/activities/{id}` → 200 `ApiActivity`. Saves the given fields; when the activity has `endedAt` (given now or before), `finish.ts` recomputes stats and geometry.
- `DELETE /v1/activities/{id}` → 200 `{ ok: true }`: deletes its points, clears geom, lastPosition, gaps, waypoints, name, note, sets `deletedAt`.
- `GET /v1/me/activities` → `ApiActivity[]`, finished only, newest first, max 500.
- `GET /v1/activities/{id}` → `ApiActivityDetail`.

```ts
// finish.ts
export async function finishActivity(db: Db, id: string, terrain?: Terrain): Promise<void>;
// reads points by seq in pages of 5000; trackStats; geometry = pieces(points with countsForDistance, unrepaired gaps + manual pauses)
// as MultiLineStringZ (z = ele ?? 0) via ST_GeomFromGeoJSON; gain/loss from terrain (Task 9) or climb(gps eles, 10).
```

- [ ] **Step 1: Write the failing tests** in `apps/api/test/activities.test.ts` (pattern of `lists.test.ts`):

```ts
it("only the owner can read, change or delete an activity", ...); // sam gets 404 on GET, POST points, PATCH, DELETE of alex's
it("stores each point once, however often a chunk is sent or re-cut", async () => {
  // POST points 0–119 twice (new idempotency keys), then 60–179 → pointCount 180
});
it("keeps the last position for later safety features", ...); // activities.lastPointAt equals the highest t, and lastPosition is that point
it("works out stats and a track when finished", async () => {
  // 1,000 points along a straight 1 km line, 1 s apart, a manual pause of 100 s → distanceM within 1% of 1000,
  // movingS = durationS - 100, climbSource "gps", geom has 2 pieces (ST_NumGeometries = 2)
});
it("finishes a 12-hour recording in under 10 s", ...); // 43,200 points in 360 chunks of 120
it("answers 410 to a late replay after the activity was deleted", ...);
it("lists only your finished activities, newest first", ...);
it("refuses points in the wrong shape", ...); // a 6-tuple → 400 invalid_request
```

- [ ] **Step 2: Run to verify they fail.** Run: `pnpm --filter @trailaroo/api test -- activities` Expected: FAIL.
- [ ] **Step 3: Implement** the schemas, routes and `finish.ts`. Add `"activity"` to `WriteKind`.
- [ ] **Step 4: Run the tests.** Run: `pnpm --filter @trailaroo/api test` Expected: PASS, and `GET /v1/openapi.json` lists the new routes.
- [ ] **Step 5: Commit.** `git commit -m "feat(api): private activities saved in chunks, finished on the server"`

### Task 9: Climb from our own terrain extract

**Files:**
- Create: `packages/core/src/terrarium.ts`, `packages/core/test/terrarium.test.ts`, `apps/api/src/activities/terrain.ts`, `apps/api/test/terrain.test.ts`
- Modify: `infra/pipelines/terrain.ts` (use `terrarium.ts`), `infra/pipelines/tiles.ts` (z12 extract), `.github/workflows/tiles.yml` (upload `terrain-z12`), `apps/api/src/env.ts` and `.env.example` (`TERRAIN_URL`, optional), `apps/api/src/main.ts`, `apps/api/package.json` (`pmtiles` 4.5.0), `apps/api/src/activities/finish.ts`

**Interfaces:**
- Produces:

```ts
// @trailaroo/core/terrarium (pure; moved from infra/pipelines/terrain.ts)
export function tileFor([lon, lat]: Position, z: number): { x: number; y: number; fx: number; fy: number };
export function terrariumAt(pixels: Uint8Array, size: number, channels: number, fx: number, fy: number): number; // bilinear, metres
// apps/api/src/activities/terrain.ts
export type Terrain = { elevationAt(p: Position): Promise<number | null> };
export function createTerrain(getTile: (z: number, x: number, y: number) => Promise<Uint8Array | null>, o?: { cacheTiles?: number }): Terrain; // z = 12, LRU of 256 decoded tiles (sharp → raw)
export function pmtilesTerrain(url: string): Terrain; // createTerrain over new PMTiles(url).getZxy
```

`finishActivity` samples each piece every 25 m (`sampleLine`), and uses `climb(elevs)` with `climbSource: "terrain"` when every sample has an elevation; otherwise GPS climb. `tiles.ts` adds `extract(MAPTERHORN, "terrain-z12", 12, { minzoom: 12, cdnCacheable: false })`, which skips the 512 MB check (only the API reads it). `TERRAIN_URL` example: `https://tiles.trailaroo.com/<region>/terrain-z12.pmtiles`.

- [ ] **Step 1: Write the failing tests.** Core: `terrariumAt` on a 2×2 tile whose pixels encode 100, 200, 300 and 400 m gives 250 at the centre; `tileFor` matches the pipeline's existing numbers for Canberra at z12. API: `createTerrain` over a synthetic 256×256 Terrarium PNG made with `sharp` (elevation rising 1 m per pixel west to east) gives the expected elevations; a finished activity walking east across it gets `climbSource: "terrain"` and a gain within 5 m of the rise; with `getTile` returning null it gets `climbSource: "gps"`.
- [ ] **Step 2: Run to verify they fail.** Run: `pnpm --filter @trailaroo/core test -- terrarium` and `pnpm --filter @trailaroo/api test -- terrain` Expected: FAIL.
- [ ] **Step 3: Implement**, moving the maths out of `infra/pipelines/terrain.ts` without changing what the pipeline computes.
- [ ] **Step 4: Run the tests.** Run: `pnpm test` Expected: PASS, including `packages/core/test/elevation.test.ts`.
- [ ] **Step 5: Commit.** `git commit -m "feat(api): climb from our terrain extract, GPS climb when it's missing"`

### Task 10: Upload as you go

**Files:**
- Create: `apps/web/lib/recorder/upload.ts`, `apps/web/lib/recorder/upload.test.ts`
- Modify: `apps/web/lib/recorder/recorder.ts` (call the uploader on `started`, `point`, `finished`; `recorder()` wires the shared outbox)

**Interfaces:**
- Consumes: Task 4 (`RecorderDb`, `Recording.upload`, `on`), Task 8 (request shapes), `Outbox` from `apps/web/lib/outbox.ts`.
- Produces:

```ts
export const CHUNK_MS = 120_000;
export const CHUNK_POINTS = 120;
export function createUploader(d: { db: RecorderDb; outbox: Pick<Outbox, "enqueue" | "entries" | "subscribe">; signedIn: () => boolean; now?: () => number }): {
  started(r: Recording): Promise<void>;   // enqueue POST /v1/activities
  point(r: Recording): Promise<void>;     // enqueue POST /v1/activities/{id}/points for seq (upload.sentSeq, nextSeq) when 120 points or 2 min since the last chunk
  finished(r: Recording): Promise<void>;  // last chunk, then PATCH with endedAt, activity, name, note, pauses, autoPauses, gaps, waypoints
  edited(r: Recording): Promise<void>;    // PATCH after a name, type, note or gap-repair change
  pending(id: string): Promise<number>;   // queued outbox entries whose path starts with /v1/activities/{id}
  replay(r: Recording): Promise<void>;    // after sign-in, or when an entry for this recording expired or failed: create, every chunk from the phone's points, then PATCH
};
```

Signed out: nothing is queued, and `replay` runs on the next sign-in (listen for the outbox's `sent` of any write, or the existing `markSignedIn`). A recording is `upload.saved` when the outbox reports the finishing PATCH `sent`. Points stay in `trailaroo-rec` until then.

- [ ] **Step 1: Write the failing tests** (fake outbox recording `enqueue` calls; the real Task 4 recorder on fake-indexeddb):

```ts
it("creates the activity first, then sends a chunk every 120 points", ...); // 250 points → create + 2 chunks (0–119, 120–239)
it("sends a chunk after 2 minutes even with fewer points", ...);
it("sends what's left, then the finish, when the hike ends", ...); // 250 points + finish → 3rd chunk 240–249, then PATCH
it("keeps everything on the phone when signed out, and sends it all once after sign-in", ...);
it("sends a recording again from the phone after its outbox entries expired", ...); // entry state "expired" → replay → same point seqs
it("after a 401 mid-hike, nothing is lost and each point is sent once after signing in", ...); // Review Focus 4
it("counts what's still to upload", ...);
```

- [ ] **Step 2: Run to verify they fail.** Run: `pnpm --filter @trailaroo/web test -- upload` Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run the tests.** Run: `pnpm --filter @trailaroo/web test` Expected: PASS.
- [ ] **Step 5: Commit.** `git commit -m "feat(web): upload recordings in chunks through the outbox"`

### Task 11: Exports and account data

**Files:**
- Create: `apps/api/src/activities/fit.ts`, `apps/api/test/activity-exports.test.ts`
- Modify: `packages/core/src/exports.ts` (`activityToGpx`), `packages/core/test/exports.test.ts`, `apps/api/src/activities/routes.ts` (GPX and FIT routes), `apps/api/src/me/routes.ts` (export and deletion), `apps/api/package.json` (`@markw65/fit-file-writer` 0.2.0; dev `fit-file-parser` 6.2.12)

**Interfaces:**
- Produces:

```ts
// @trailaroo/core/exports
export function activityToGpx(a: { name: string; activity: Activity; points: Point[]; breaks: Span[] }, o: { appName: string }): string; // one <trkseg> per piece
// apps/api/src/activities/fit.ts
export function activityToFit(a: { activity: Activity; startedAt: number; endedAt: number; movingS: number; distanceM: number; points: Point[] }): Uint8Array;
// file_id (type activity), event start/stop, one record per point (position_lat/long via latlng(radians), altitude, cumulative distance), one lap, session (sport from the family), activity.
```

- `GET /v1/activities/{id}/gpx` → `application/gpx+xml`, `Content-Disposition: attachment; filename="<name or activity>-<YYYY-MM-DD>.gpx"`.
- `GET /v1/activities/{id}/fit` → `application/vnd.ant.fit`, same filename with `.fit`.
- `GET /v1/me/export` gains `activities`: each finished activity's fields, its points, and its GPX as a string.
- `deleteAccount` deletes every activity's points and clears it the way `DELETE` does, before soft-deleting the user.

- [ ] **Step 1: Write the failing tests.** Core: `activityToGpx` on two pieces has 2 `<trkseg>` and every point as `<trkpt>` with `<time>` and `<ele>`, and escapes the name. API: the FIT file of a 100-point activity parses with `fit-file-parser` to 100 records whose first and last positions match within 1e-5°, a session with the right total distance within 1 m, and sport "hiking" for hiking (walking for walking, cycling for bikes); GPX and FIT are 404 for another user; the export lists the activity with its points and GPX; after account deletion `activityPoints` has no rows for the user and the activity has no geometry.
- [ ] **Step 2: Run to verify they fail.** Run: `pnpm --filter @trailaroo/api test -- activity-exports` and `pnpm --filter @trailaroo/core test -- exports` Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run the tests.** Run: `pnpm test` Expected: PASS.
- [ ] **Step 5: Commit.** `git commit -m "feat(api): GPX and FIT for recordings, in the export and gone with the account"`

### Task 12: Summary, logbook, edit and delete

**Files:**
- Create: `apps/web/components/record/summary.tsx`, `apps/web/components/record/splits-table.tsx`, `apps/web/app/(app)/activities/[id]/page.tsx`, `apps/web/app/(app)/activities/[id]/activity-view.tsx`, `apps/web/components/you/logbook.tsx`, `apps/web/e2e/record-upload.spec.ts`
- Modify: `apps/web/components/record/record-screen.tsx` (finished state shows the summary), `apps/web/app/(app)/you/you-view.tsx` (Logbook section, lazily loaded), `apps/web/components/elevation-profile.tsx` only if it needs a prop to work without grades (keep its current behaviour on the trail page)

**Interfaces:**
- Consumes: Tasks 4, 8, 10, 11.
- Produces:

```ts
export function Summary(p: { source: { kind: "local"; recording: Recording; points: Point[] } | { kind: "server"; activity: ApiActivityDetail }; uploadState: { saved: boolean; pending: number; signedIn: boolean } }): JSX.Element;
export function Logbook(): JSX.Element; // GET /v1/me/activities merged with local finished-but-unsaved recordings, newest first
```

The summary shows what the approved `summary.html` shows (gap repair buttons come in Task 14). Edits (name, type, note) save to Dexie and call `uploader.edited`. Delete asks to confirm, then queues `DELETE /v1/activities/{id}` and removes the local copy. GPX and FIT buttons link to the Task 11 routes; for an unsaved recording they're disabled with "Available once it's saved". `/activities/[id]` loads the local recording when this phone has it, else the API.

- [ ] **Step 1: Write the e2e tests:**

```ts
test("records offline, then uploads every point exactly once when back online", async ({ page, context }) => {
  // signInByEmail; /record; Start; setOffline(true); walk 300 m; Finish → "Uploading N pieces"
  // setOffline(false) → "Saved to your account"; GET /v1/activities/{id} → pointCount === points in "trailaroo-rec"
});
test("a signed-out recording is kept on the phone and saved after signing in", ...);
test("the logbook lists the hike, and it opens", ...);
test("the GPX and FIT downloads parse", ...); // page.request.get → GPX has N <trkpt>; FIT parses with fit-file-parser to N records
test("deleting a hike removes it from the logbook", ...);
test("the summary and logbook pass axe", ...);
```

- [ ] **Step 2: Run to verify they fail.** Run: `pnpm --filter @trailaroo/web e2e -- record-upload.spec.ts` Expected: FAIL.
- [ ] **Step 3: Implement** from the approved mock-ups.
- [ ] **Step 4: Run everything.** Run: `pnpm lint && pnpm typecheck && pnpm test && pnpm e2e` Expected: all PASS.
- [ ] **Step 5: Commit, then PR checkpoint.** `git commit -m "feat(web): hike summary, logbook, edit, delete and downloads"`. Finished-feature checks, then ask the maintainer before pushing PR 3. The PR says `TERRAIN_URL` needs setting on the Railway api service after the maintainer runs the "Map tiles" Action (it costs nothing; ask before changing production variables).

---

## PR 4: navigation

### Task 13: Navigation maths in core

**Files:**
- Create: `packages/core/src/navigation.ts`, `packages/core/test/navigation.test.ts`
- Modify: `packages/core/src/geo.ts` (`nearestOnLines` gains an optional `window?: { fromM: number; toM: number }`; behaviour without it unchanged), `packages/core/package.json` (`./navigation`)

**Interfaces:**
- Produces (`@trailaroo/core/navigation`):

```ts
export type FollowTrail = { slug: string; name: string; lines: Position[][]; lengthM: number; routeType: "loop" | "one-way"; start: Position }; // declared in Task 4
export const WINDOW = { behindM: 300, aheadM: 500 };
export function progress(p: Position, trail: FollowTrail, lastAtM: number | null): { atM: number; offM: number; doneM: number; toGoM: number };
// atM: windowed projection (whole line when lastAtM is null); offM: distance to the nearest point of the whole trail.
export const OFF_ROUTE = { triggerM: 25, clearM: 15, maxAccuracyM: 20, streak: 2 };
export type OffRoute = { off: boolean; streak: number };
export function offRoute(s: OffRoute, offM: number, accuracy: number): OffRoute;
export function timeToGoS(toGoM: number, movingS: number, doneM: number): number | null; // null until 200 m done
export function sunset(day: Date, at: Position): Date | null; // NOAA solar position; null when the sun doesn't set
export function bearingDeg(a: Position, b: Position): number; // 0 = north, clockwise
export function nearestOnTrail(p: Position, trail: FollowTrail): Position;
export function repairLine(gap: Gap, mode: "trail" | "straight", trail?: FollowTrail): { line: Position[]; addedM: number } | null; // "trail" null unless both ends within 50 m
export function toDms(lat: number, lon: number): string; // "35°16′51″ S 149°07′48″ E"
```

The off-route rule: a fix with accuracy worse than 20 m leaves the state as it is. Otherwise, `offM > 25` adds one to the streak and sets `off` at 2; `offM <= 15` sets `off` false and the streak to 0; between 15 and 25 the streak goes to 0 and `off` stays as it was.

- [ ] **Step 1: Write the failing tests:**

```ts
it("raises the alert by 30 m when walking straight off the trail", () => {
  // fixes 1 m apart heading away at right angles, accuracy 5: first `off` true at offM in (25, 30]
});
it("never fires on GPS wobble of ±15 m", () => { /* 10,000 seeded random offsets in [-15, 15], accuracy 10 → never off */ });
it("ignores fixes with poor accuracy", () => { /* offM 60, accuracy 30, twice → off false */ });
it("clears when back within 15 m", ...);
it("follows an out-and-back trail without jumping to the other leg", () => {
  // a trail that goes 1 km north and back on a line 5 m to the side: walking back, atM goes 1000 → 2000, never drops to the outbound leg
});
it("follows a loop past its start", ...); // atM near lengthM at the end, not 0
it("puts sunset in Canberra on 21 June within 2 minutes of 5:00 pm AEST", () => {
  // Geoscience Australia: 21 Jun 2026 Canberra sunset 17:00 AEST (07:00 UTC) ±2 min
});
it("repairs a gap along the trail only when both ends are within 50 m", ...);
it("formats degrees, minutes and seconds", () => expect(toDms(-35.2809, 149.13)).toBe("35°16′51″ S 149°07′48″ E"));
```

Check the sunset reference against the Geoscience Australia sunrise/sunset calculator before writing the expected value, and put its link in a comment.

- [ ] **Step 2: Run to verify they fail.** Run: `pnpm --filter @trailaroo/core test -- navigation` Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run the tests.** Run: `pnpm --filter @trailaroo/core test` Expected: PASS, including the existing `geo.test.ts`.
- [ ] **Step 5: Commit.** `git commit -m "feat(core): trail progress, off-route rule, sunset and gap repair"`

### Task 14: Following a trail on the record screen, and gap repair

**Files:**
- Create: `apps/web/components/record/follow-panel.tsx`, `apps/web/components/record/offroute-banner.tsx`, `apps/web/components/record/route-back.tsx`, `apps/web/components/record/emergency-sheet.tsx`, `apps/web/components/record/gap-repair.tsx`, `apps/web/lib/recorder/alert-sound.ts`, `apps/web/lib/recorder/heading.ts`, `apps/web/e2e/navigate.spec.ts`
- Modify: `apps/web/app/(app)/record/page.tsx` (reads `?trail=`, fetches it with `getTrail`, passes a `FollowTrail` prop), `apps/web/components/record/record-screen.tsx`, `apps/web/components/record/summary.tsx`, `apps/web/app/(app)/trails/[slug]/page.tsx` ("Start this trail" link to `/record?trail=<slug>`), `apps/web/lib/recorder/recorder.ts` (stores the `FollowTrail` on the recording at Start, so following works offline)

**Interfaces:**
- Consumes: Task 13, Task 4, Task 10 (`edited` for repairs), Task 8 (the server recomputes on PATCH).
- Produces:

```ts
// alert-sound.ts
export function unlockAudio(): void; // called in the Start button's tap handler
export function offRouteAlert(): void; // two short tones through Web Audio, plus navigator.vibrate?.([200, 100, 200])
// heading.ts
export function watchHeading(on: (deg: number) => void): () => void; // deviceorientationabsolute, or webkitCompassHeading on iOS
export async function askHeadingPermission(): Promise<boolean>; // DeviceOrientationEvent.requestPermission where it exists
```

The server also needs repaired gaps for stats: `finishActivity` (Task 8) uses `repairLine` with the trail's `lines` from `getTrail` to compute `addedM` itself; the phone's `addedM` is only for its own display. Add that and an API test ("a gap repaired along the trail adds its length as estimated distance").

- [ ] **Step 1: Write the e2e tests:**

```ts
test("Start this trail opens the recorder following it", ...);
test("going off route shows the banner by 30 m and it clears when back", async ({ page, context }) => {
  // follow the fixture trail; walk 100 m on it; step off at right angles 1 m per fix:
  // banner hidden while under 25 m off; visible once 30 m off; text "You're {n} m off the trail"; back on the trail → hidden
});
test("wobble of ±15 m along the trail never shows the banner", ...); // 300 m with seeded offsets
test("I'm going this way on purpose silences it until back on the trail", ...);
test("route back gives a distance and a bearing to the trail", ...);
test("the emergency sheet works offline and shows the position", ...); // setOffline(true); open it; decimal and DMS shown; "Call 000" is a tel: link
test("a gap can be filled along the trail, and its distance is marked estimated", ...); // reload mid-walk with a 100 m jump; Follow the trail → summary "100 m estimated" (±10%)
test("the following and off-route screens pass axe", ...);
```

- [ ] **Step 2: Run to verify they fail.** Run: `pnpm --filter @trailaroo/web e2e -- navigate.spec.ts` Expected: FAIL.
- [ ] **Step 3: Implement** from the approved mock-ups: follow panel (done, to go, time to go, back before or after sunset), banner with direction ("to your left/right" from the bearing to the nearest trail point versus the heading, or "north-east of you" with no heading), sound and vibration once per alert, "I'm going this way on purpose", Route back and Back to start, compass permission on first use, emergency sheet (Call 000 `tel:000`, the 112 and PLB note, position decimal and DMS with accuracy, nearest road access = the trail start and its distance back along the trail, "Send my position by text" = `sms:?&body=<coords>`), battery saver note, gap repair on the summary.
- [ ] **Step 4: Run everything.** Run: `pnpm lint && pnpm typecheck && pnpm test && pnpm e2e` Expected: all PASS.
- [ ] **Step 5: Commit.** `git commit -m "feat(web): follow a trail with off-route alerts, route back, emergency screen and gap repair"`

### Task 15: SPEC, docs and the hand-over to the real-hike test

**Files:**
- Modify: `docs/SPEC.md`, `.env.example`, `apps/worker/README.md` only if it lists API env vars (else leave it), `README.md` or `CONTRIBUTING.md` where `pnpm dev` is described (one line on `/record?gps=replay`)

- [ ] **Step 1: Record the decisions** from "Decisions made while planning" in SPEC > Risks and open questions > Decisions made (dated 16 Dec 2026), and change SPEC > Data model's track geometry to `MultiLineStringZ` with the reason. Mark SPEC > Feature inventory items done only where fully built (recording, gaps, navigation, logbook, GPX/FIT for recordings). Don't tick any M4 acceptance check: they wait for the real-hike test.
- [ ] **Step 2: Check.** Run: `pnpm lint && node docs/mockups/check.mjs` Expected: PASS.
- [ ] **Step 3: Commit, then PR checkpoint.** `git commit -m "docs: M4 part 1 decisions"`. Finished-feature checks (code-simplifier, web-design-guidelines on the new screens, /code-review), then ask the maintainer before pushing PR 4.
- [ ] **Step 4: Hand over the real-hike test** (design step 5): a 3-hour hike with the screen on, on an iPhone (iOS 18.4 or later) and an Android phone; force-quit once mid-hike; walk 50 m off the trail once; close the app once to make a gap. Then write part 2's plan from what the hike shows.
