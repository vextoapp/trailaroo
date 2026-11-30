# M2 plan 5: Conditions worker and official alerts. Implementation plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A scheduled conditions worker fetches NSW RFS fire danger and total fire bans, ACT ESA fire danger, and NSW NPWS park alerts and closures every 30 minutes and writes `conditions/alerts.json` to R2. The trail page shows a "Safety today" block and Explore gets alert badges, a "Hide trails with closures" filter and closed-trail map pins, all following the spec's rules for alerts: always with source and time, expired alerts hidden in the browser, stale feeds flagged, never "no alerts" when we don't know.

**Architecture:** `apps/worker` is a small Node program (no framework) that runs once and exits. `WORKER_ROLES=conditions` selects the job. It fetches the three feeds, parses each into our own shape, carries over the last good copy of any feed that fails, and hands the file to a `Publisher` (R2 now, M3's `/ingest/conditions` later). The worker knows parks, track names and fire districts, never trails. The browser joins alerts to trails at view time with pure functions in `packages/core/src/alerts.ts` (client-safe, `zod/mini`). The web server proxies the file at same-origin `/conditions/alerts.json` with a 60-second cache, so the service worker can cache it network-first and e2e tests can point it at a local stand-in (like weather). Both UI pieces load in lazy chunks, so first-load JS doesn't grow.

**Tech Stack:** Node 24, TypeScript strict, Zod 4 (worker), `zod/mini` (browser), `aws4fetch` for signed R2 `PUT`/`GET` (tiny, no dependencies; Cloudflare's suggested client), `@sentry/node` for errors and the cron check-in (only when `SENTRY_DSN` is set), Next.js 16.4 route handler, Serwist `NetworkFirst`, Vitest, Playwright + axe. Check `aws4fetch`, `@sentry/node` (`captureCheckIn` with `monitorConfig`) and Railway cron services with Context7 before Task 4.

**Spec:** `docs/superpowers/specs/2026-11-27-m2-explore-trail-pages-design.md` > Fire danger and park alerts (safety), its Rules for alerts, Anti-goals, Constraints and Needs a person. `docs/SPEC.md` > Hosting > Raspberry Pi conditions worker; Open data sources; Decisions made. Mock-ups: `docs/mockups/trail.html` (alert states from plan 1), `docs/mockups/explore.html` (badges).

## What the feeds really are (checked 30 Nov 2026)

| Feed | URL | Licence | What's in it |
|---|---|---|---|
| NSW RFS fire danger and bans | `https://www.rfs.nsw.gov.au/feeds/fdrToban.xml` (listed on data.nsw.gov.au) | CC BY 3.0 AU (SPEC) | 21 districts incl. "ACT"; `DangerLevelToday/Tomorrow` (`NONE`, `MODERATE`, `HIGH`, `EXTREME`, `CATASTROPHIC`), `FireBanToday/Tomorrow` (`Yes`/`No`). **No issue time in the body**; the HTTP `Last-Modified` header carries it (19:13 UTC = 6:13 am on 30 Nov). |
| ACT ESA fire danger and bans | `https://esa.act.gov.au/feeds/firedangerrating.xml` (listed on data.act.gov.au, dataset 7zub-jyjj) | CC BY 4.0 | Same shape, one district "ACT", ratings in title case (`No Rating`, `Moderate`), and a `lastBuildDate`. The ESA declares ACT total fire bans, so ACT comes from here, not from the RFS copy. |
| NSW NPWS alerts and closures | `https://api-prd.nswparks.cloud/api/v1/AlertsClosures/alerts/AD1E62CD-1182-456A-9397-EB08FF3EC793` (the JSON the NPWS "Alerts list" page itself loads) | Site content is CC BY 4.0 (nationalparks.nsw.gov.au/copyright-disclaimer); the API has no published terms | 430 alerts, each with `Type` (Closure, Notice, Safety warning, NPWS fire ban, Bushfire), `Title`, `AlertDateTimes` (start and end in UTC, sometimes several windows), and `Locations`: parks and named walking tracks, each with `EntireArea` (whole thing or part) and a point. 12 MB, 2.3 MB gzipped. |

**Why not the NPWS RSS feed the spec names** (`/api/rssfeed/get`): its newest item is from 20 Oct 2026, while the JSON has alerts first published today. It looks frozen. It's also one item per park with all alerts as one HTML blob, so we couldn't tell a closure from a notice or find its dates. **This is a decision for the maintainer (Q1 below).**

## Questions for the maintainer (recommendations in bold)

1. **NPWS source:** **use the JSON API the NPWS website uses**, with a clear User-Agent, gzip, and one call per 30 minutes (about 110 MB a day of their bandwidth). Mention it in the permission email to NPWS. Fallback if NPWS objects: the RSS feed, with headline-only park alerts and no "Closed" state.
2. **What we show from NPWS until permission:** the alert's type, its title (their headline, e.g. "Upcoming closure today due to roadworks"), the park or track, its times, and a link. Never the description. Matching uses the structured park and track names, which is not republishing text. **Keep it so.**
3. **NPWS park fire bans** (225 of the park listings; campfire and wood-barbecue bans) count as park alerts under the spec's rule, so most NSW park trails will carry a "Park alert". **Show them, but sorted last and in a quieter "Notice" style**; closures, bushfires and safety warnings come first.
4. **Missed-run alerting: Sentry.** Every Sentry plan includes one cron monitor, which is exactly what we need. Sentry isn't set up anywhere yet, so the maintainer creates a Sentry project and gives the worker its DSN as a Railway variable; the worker then creates the monitor itself on its first check-in. Healthchecks.io is the fallback if you'd rather not.

## Global Constraints

- One PR from branch `claude/m2-plan-5-alerts-48df8d`. Ask before pushing and before merging. No Railway, Cloudflare or Sentry changes by the builder; no credentials handled.
- Running cost: the worker is a Railway cron service, about 10 seconds of a 0.5 GB container every 30 minutes, well under US$0.10 a month. R2: 1,440 writes a month (free tier 1 million). Sentry free plan. State this in the PR.
- Worker under **300 MB** RAM (measured, Task 4), no native modules, `node:24-alpine` image that builds for amd64 and arm64.
- The worker never sees the trail list. It matches nothing to trails; it only names parks, tracks and districts.
- Safety rules (spec > Rules for alerts), enforced in `packages/core/src/alerts.ts` and only there:
  - a feed's latest good fetch is the truth; an alert's end time is checked in the browser at view time; no end time means it shows until it leaves the feed;
  - "Closed" only when a current NPWS closure names the whole park, or names the trail's own track (whole track);
  - every other current alert for the park is "Park alert: check before you go";
  - a feed whose last good fetch is over **60 minutes** old is stale: show "Alerts may be out of date, last checked {ago}. Check the official site." with links, and never "no alerts";
  - a missing or unreadable file shows "We couldn't load alerts. Check the official sites." with links, never "no alerts";
  - ACT trails: ESA fire danger plus "Park closures aren't tracked here yet. Check ACT Parks";
  - every alert shows its source and a time.
- Strings through i18n. Trail-page strings go in `en-AU.trail.json`; Explore strings in `en-AU.json` only if an always-loaded component needs them (the badges and filter chip are lazy, so they can use the trail catalogue's loader pattern via the lazy chunk).
- First-load JS: trail page 191.6 kB, Explore 185.6 kB (kB = 1000 bytes, `docs/perf/2026-11-28-m2-baseline.md`). Neither may grow by more than 1 kB: the safety block and the Explore alerts code load as lazy chunks. Measure after Tasks 5 and 6.
- WCAG 2.2 AA: each alert is one `role="note"` block with source and time inside it; colour is never the only signal ("Closed" is text plus icon); map pins for closed trails have a list version (the card badges).
- Attribution where alerts show: "Fire danger from NSW RFS (CC BY 3.0 AU)", "ACT fire danger from the ACT Emergency Services Agency (CC BY 4.0)", "Park alerts from NSW National Parks and Wildlife Service, © State of NSW and DCCEEW (CC BY 4.0)".
- e2e tests that mock alerts use a local stand-in server (like `open-meteo-fixture.mjs`) through `ALERTS_URL`, never the live CDN.

## Data shape: `conditions/alerts.json` (version 1)

```ts
type AlertsFile = {
  version: 1;
  generatedAt: string;               // ISO, when this run wrote the file
  feeds: Record<"rfs" | "esa" | "npws", {
    ok: boolean;                     // the latest attempt succeeded
    checkedAt: string;               // the latest attempt
    lastGoodAt?: string;             // the latest success (absent if never)
    issuedAt?: string;               // the feed's own time (Last-Modified, lastBuildDate), when it has one
    error?: string;                  // short reason when !ok, e.g. "HTTP 503", "no districts"
  }>;
  fire: {                            // keyed by FireDistrict, from RFS (NSW) and ESA (ACT)
    district: FireDistrict; source: "rfs" | "esa";
    days: { date: string /* YYYY-MM-DD, Australia/Sydney */; rating: FireRating; totalFireBan: boolean }[];
  }[];
  parkAlerts: {                      // NPWS
    id: string; kind: "closure" | "bushfire" | "safety" | "notice" | "fire-ban";
    title: string; link: string; emergency: boolean;
    updatedAt: string;               // LastModifiedDate
    windows: { from: string; to?: string }[];   // UTC ISO
    parks: { name: string; whole: boolean }[];
    tracks: { name: string; whole: boolean; at: [number, number] }[];
  }[];
};
type FireRating = "none" | "moderate" | "high" | "extreme" | "catastrophic";
```

Only `Park` locations and `Walking tracks` locations are kept (campgrounds, picnic areas and the rest are dropped; the alert still shows on its park if it lists one). An alert with neither is dropped. Expected size under 150 KB, about 25 KB gzipped.

## Review Focus

1. **A feed fails after earlier good runs** (RFS times out at 3 am): the file keeps the last good RFS data with its old `lastGoodAt`, marks `ok: false`, and the page shows the stale banner once 60 minutes pass, never "no alerts" → Task 4 test `carries over the last good feed on failure` and Task 2 test `stale after 60 minutes`.
2. **A feed answers 200 but with junk** (an HTML error page, an empty district list, NPWS returning `[]`): treated as a failure, not as "all clear" → Task 3 tests `rejects html`, `rejects missing districts`, `rejects zero alerts`.
3. **An alert that has ended while the page sat open, or offline for a day:** hidden at view time; a fire rating for yesterday's date isn't shown as today's → Task 2 tests with `now` after `to`, and with the file's `days` only for yesterday (shows "Today's fire danger isn't in the latest data" plus the stale state).
4. **Name collisions:** "Wonga Walk" exists in several parks; a closure of one must not close the others → Task 2 test: a closure naming the track in another park, 300 km away, leaves the trail open. Track names match only when normalised names are equal and the alert lists the trail's park or the track's point is within 5 km of the trail's bounding box.
5. **Multi-window and upcoming closures** (an alert with 18 weekend windows): "Closed" only inside a window; between windows it shows "Coming up: closed from {date}"; after the last window it's gone → Task 2 test with three windows and `now` before, inside, between and after.

---

### Task 1: Mock-up gaps

Plan 1 drew the main states. This task adds what the real feeds need.

**Files:**
- Modify: `docs/mockups/trail.html`, `docs/mockups/explore.html`, `docs/mockups/mockups.css`

- [ ] **Step 1: Trail page states.** Add to the `.safety` switcher: "Part closed" (the trail's own track partly closed: warning, "Part of this track is closed." + headline), "Coming up" (info, "Coming up: closed from Sat 9 Jan." + headline), "Not in a park" (NSW, no park: fire danger only plus neutral "This trail isn't in a national park, so NPWS alerts don't cover it."), "Not tracked" (Jervis Bay: neutral "Fire danger and park alerts aren't tracked here yet." with links to the official sites), "Couldn't load" (warning, "We couldn't load alerts. Check the official sites." with links). Fire notice shows today's rating with the AFDRS colour, the ban line, and "Tomorrow: High, total fire ban" on a second line; on a ban day the ban line is bold with the fire icon. When there are more than 3 park alerts, show 3 and a `<details>` "4 more alerts for this park". Each block keeps `data-alert` and a `.src` with a time.
- [ ] **Step 2: Credits.** Under the safety block: the three attribution lines from Global Constraints, as `.meta`.
- [ ] **Step 3: Explore.** Restore the "Closures" group in the filters sheet with the chip "Hide trails with closures" and the note "Hides trails NSW NPWS lists as closed. Park-wide notices still show." On the map, a closed trail's start pin gets a danger ring and a cross; legend line "Closed (NSW NPWS)". Card badges stay as plan 1 drew them.
- [ ] **Step 4:** `node docs/mockups/check.mjs`. Expected: all OK. View every state at 320 px and 1280 px: no sideways scroll; each state reads with its source in VoiceOver order.
- [ ] **Step 5:** Commit: `docs(mockups): alert states for the real feeds (part closed, coming up, not in a park, not tracked, couldn't load)`.

### Task 2: Alerts file schema and the rules (core)

**Files:**
- Create: `packages/core/src/alerts.ts`, `packages/core/test/alerts.test.ts`
- Modify: `packages/core/src/client.ts` (export it), `packages/core/src/explore.ts` + `explore-trail.ts` (add `bbox` and `fireDistricts` to `ExploreTrail`)

**Interfaces:**
- Produces:
  - `FIRE_RATINGS = ["none","moderate","high","extreme","catastrophic"] as const`, `type FireRating`; `type FeedId = "rfs" | "esa" | "npws"`; `type ParkAlertKind`.
  - `alertsFileSchema` (`zod/mini`, the shape above; dates as ISO strings checked with a regex, not `Date` objects), `type AlertsFile`, `type ParkAlert`.
  - `STALE_AFTER_S = 3600`; `TRACK_NEAR_M = 5000`.
  - `normaliseName(s: string): string`: lower case, accents and punctuation removed, `&` → `and`, whitespace collapsed. Nothing else (no stripping of "walk"/"track": a guess).
  - `isCurrent(a: ParkAlert, now: Date): boolean` (inside any window; a window with no `to` is open-ended) and `nextWindow(a, now): { from: string; to?: string } | undefined` (the next window starting after `now`).
  - `type SafetyTrail = { name: string; park?: string; bbox: [number, number, number, number]; fireDistricts?: readonly FireDistrict[] }` (both `Trail` and `ExploreTrail` satisfy it).
  - `trailSafety(file: AlertsFile, trail: SafetyTrail, now: Date): TrailSafety` where
    ```ts
    type TrailSafety = {
      tracked: "nsw" | "act" | "none";          // from fireDistricts: includes "ACT" → act; other district → nsw; none → none
      fire?: { rating: FireRating; totalFireBan: boolean; tomorrow?: { rating: FireRating; totalFireBan: boolean };
               source: "rfs" | "esa"; issuedAt?: string } | "missing";   // worst across the trail's districts; "missing" when today's date isn't in the data
      status: "closed" | "part-closed" | "alert" | "clear" | "unknown" | "not-covered" | "act-untracked" | "untracked";
      alerts: { alert: ParkAlert; match: "park" | "track"; upcoming: boolean }[];   // sorted: closures, bushfire, safety, notice, fire-ban; current before upcoming
      stale: FeedId[];                           // feeds this trail depends on whose lastGoodAt is missing or older than STALE_AFTER_S
      lastGoodAt?: string;                       // the oldest lastGoodAt among those feeds (for "last checked")
    };
    ```
    `status` is worked out from the last good data even when stale; "clear" only when the NPWS feed isn't stale and nothing matches, and "unknown" instead when it is stale or has never succeeded (the UI never says "no alerts" for it); "not-covered" for an NSW trail with no park; "untracked" when `tracked` is "none".
  - `isClosed(file: AlertsFile, trail: SafetyTrail, now: Date): boolean` (`trailSafety(...).status === "closed"`), for the Explore filter.
  - `todayIn(now: Date, tz = "Australia/Sydney"): string` (YYYY-MM-DD).

- [ ] **Step 1: Failing tests** (a hand-built `AlertsFile` fixture, `now` fixed):
  - Closure on park "Royal National Park" with `whole: true`, inside its window → trail in that park `closed`; same with `whole: false` → `alert`; a notice → `alert`; the same closure with `now` after `to` → `clear` and no alerts.
  - Track closure "Wonga Walk" `whole: true` listing the trail's park → `closed`; `whole: false` → `part-closed`; listing no park but `at` 2 km outside the bbox → `closed`; `at` 300 km away and another park → `clear` (Review Focus 4); trail named "Wonga Walk Loop" → not matched.
  - Three windows; `now` before the first → `alert` with `upcoming: true`; inside the second → `closed`; between → upcoming; after the last → gone (Review Focus 5).
  - Fire: districts `["Greater Sydney Region","Illawarra/Shoalhaven"]` with moderate and high → high; a ban in either → ban; ACT trail reads the `esa` entry; days only for yesterday → `fire: "missing"`.
  - `stale after 60 minutes`: `npws.lastGoodAt` 61 minutes before `now` and nothing matching → `stale: ["npws"]`, `status: "unknown"`; with a matching closure → still `closed`; 59 minutes → not stale, `clear`. A feed with no `lastGoodAt` → stale.
  - ACT trail → `act-untracked` whatever NPWS says; trail with no districts → `untracked`; NSW trail with no park → `not-covered`.
  - Sorting: a fire-ban notice and a closure → closure first.
  - `alertsFileSchema` rejects `version: 2`, a bad date string, an unknown district.- [ ] **Step 2:** `pnpm --filter @trailaroo/core test`. Expected: FAIL.
- [ ] **Step 3:** Implement. Distance from `at` to the bbox: 0 inside, else haversine to the nearest bbox edge point (`distanceM` from `geo.ts`).
- [ ] **Step 4:** Tests, `pnpm typecheck`, and `client-imports.test.ts` pass. Commit: `feat(core): alerts file schema and the rules for matching alerts to trails`.

### Task 3: Feed parsers (worker)

**Files:**
- Create: `apps/worker/package.json` (`@trailaroo/worker`, `type: module`, scripts `start: node dist/main.js`, `build: esbuild src/main.ts --bundle --platform=node --format=esm --outfile=dist/main.js` (externalising `@sentry/node`), `test: vitest run`, `typecheck: tsc --noEmit`), `apps/worker/tsconfig.json`, `apps/worker/src/feeds/rfs.ts`, `esa.ts`, `npws.ts`, `apps/worker/test/feeds.test.ts`, `apps/worker/test/fixtures/fdrToban.xml`, `firedangerrating.xml`, `npws.json` (real responses from 30 Nov 2026, NPWS trimmed to about 15 alerts covering every `Type`, a multi-window alert, a track-only alert and an upcoming one)

**Interfaces:**
- Consumes: `FIRE_DISTRICTS`, `alertsFileSchema` pieces from Task 2 (worker uses full Zod for its own input schemas).
- Produces:
  - `parseRfs(xml: string, lastModified: string | null): { issuedAt?: string; fire: AlertsFile["fire"] }`: NSW districts only (skips "ACT"), `days` for the issue date and the next day in Australia/Sydney (issue date from `Last-Modified`; when absent, the fetch time). Throws on: no `<District>`, any NSW district missing, an unknown rating word.
  - `parseEsa(xml: string): { issuedAt: string; fire: AlertsFile["fire"] }`: the one ACT district, issue date from `lastBuildDate`, ratings case-insensitive, "No Rating" → `none`. Throws on no ACT district.
  - `parseNpws(json: unknown, base = "https://www.nationalparks.nsw.gov.au"): AlertsFile["parkAlerts"]`: Zod schema for the fields we use only (`.passthrough()` not needed; unknown keys ignored). `Type` map: Closure→closure, Bushfire→bushfire, "Safety warning"→safety, Notice→notice, "NPWS fire ban"→fire-ban; an unknown type → notice (logged). Dates without a zone are UTC. Link: first park's `Url` + `/local-alerts`, else the first track's `Url`, else `/alerts/alerts-list`. Keeps only `Park` and `Walking tracks` locations; drops alerts left with neither. Throws on a non-object, or zero alerts in the input.
  - `fetchFeed(url: string, opts: { timeoutMs: number }): Promise<{ text: string; lastModified: string | null }>`: `User-Agent: TrailarooConditions/0.1 (+https://github.com/vextoapp/trailaroo)`, `Accept-Encoding: gzip`, 30 s timeout; throws `Error("HTTP 503")` on a non-2xx, and on a `text/html` content type.

- [ ] **Step 1: Failing tests:** `parseRfs` on the fixture gives 20 NSW districts, `Far Western` today `moderate`, dates `2026-11-30` and `2026-12-01` from `Sun, 29 Nov 2026 19:13:22 GMT`. `parseEsa` gives ACT today `none`, tomorrow `moderate`, `issuedAt` `2026-11-29T19:46:20.000Z`. `parseNpws`: the Whiskey Creek closure has kind `closure`, two tracks with `whole: true`, window to `2026-12-18T04:30:00.000Z`; the multi-window alert keeps every window; a campground-only alert is dropped. Errors: `rejects html` (an HTML page to each parser), `rejects missing districts` (RFS with one district removed), `rejects zero alerts` (`{"Alerts":[]}`).
- [ ] **Step 2:** `pnpm --filter @trailaroo/worker test`. Expected: FAIL.
- [ ] **Step 3:** Implement. Reuse the tag-reading approach of `parseFireFeed` in `packages/core/src/fire.ts` (regex over `<District>` blocks; no XML library).
- [ ] **Step 4:** Tests and typecheck pass. Commit: `feat(worker): RFS, ESA and NPWS feed parsers with real fixtures`.

### Task 4: The run: collect, carry over, publish, check in

**Files:**
- Create: `apps/worker/src/main.ts`, `apps/worker/src/conditions.ts`, `apps/worker/src/publish.ts`, `apps/worker/src/monitor.ts`, `apps/worker/test/conditions.test.ts`, `apps/worker/Dockerfile`, `apps/worker/railway.json`, `apps/worker/README.md`
- Modify: `.env.example`, `turbo.json` (worker `dist/**` output), root `package.json` (`worker:conditions` script: `pnpm --filter @trailaroo/worker build && node apps/worker/dist/main.js`)

**Interfaces:**
- Consumes: Task 3 parsers, `alertsFileSchema`.
- Produces:
  - `type Publisher = { read(): Promise<AlertsFile | undefined>; write(file: AlertsFile): Promise<void> }`.
  - `r2Publisher(env: { R2_ACCOUNT_ID; R2_ACCESS_KEY_ID; R2_SECRET_ACCESS_KEY; R2_BUCKET }): Publisher` with `aws4fetch`: `GET`/`PUT` `https://<account>.r2.cloudflarestorage.com/<bucket>/conditions/alerts.json`, `Content-Type: application/json`, `Cache-Control: public, max-age=60`. A 404 on read → `undefined`; a read that fails schema → `undefined` and a Sentry warning.
  - `filePublisher(path: string): Publisher` (for local runs and tests; default when no R2 variables are set, writing `.data/conditions/alerts.json`).
  - `runConditions(deps: { fetchFeed; publisher: Publisher; now: () => Date; report: (feed: FeedId, err: Error) => void }): Promise<{ file: AlertsFile; failed: FeedId[] }>`: fetches the three feeds in parallel; for each failure keeps the previous file's data for that feed and its `lastGoodAt`, sets `ok: false`, `checkedAt`, `error`; validates the result with `alertsFileSchema` before writing.
  - `main.ts`: reads `WORKER_ROLES` (comma list; runs `conditions` when listed, exits 0 with a log when not); wraps the run in a Sentry cron check-in (`monitorSlug: "conditions"`, `monitorConfig: { schedule: { type: "crontab", value: "*/30 * * * *" }, checkinMargin: 10, maxRuntime: 5, timezone: "Australia/Sydney" }`), status `error` when any feed failed or the write failed; exits non-zero only when the write failed.
- [ ] **Step 1: Failing tests** with a fake `fetchFeed` and `filePublisher` in a temp dir: first run, all good → three feeds `ok`, `lastGoodAt` = now. Second run with RFS throwing → `carries over the last good feed on failure` (RFS districts unchanged, `ok: false`, `lastGoodAt` from run one, `error: "HTTP 503"`), `report` called once with `rfs`. First-ever run with NPWS failing → `npws` has no `lastGoodAt` and `parkAlerts: []`. A previous file that fails the schema is ignored (treated as no previous file).
- [ ] **Step 2:** Run. Expected: FAIL. **Step 3:** Implement.
- [ ] **Step 4:** Tests pass. Then a live local run: `WORKER_ROLES=conditions pnpm worker:conditions`, with `/usr/bin/time -l` on macOS. Expected: `.data/conditions/alerts.json` written, valid, under 150 KB; maximum resident set size under 300 MB (record the figure in the README and PR).
- [ ] **Step 5: Container.** `Dockerfile`: `node:24-alpine`, pnpm deploy of the worker only, `CMD ["node","dist/main.js"]`, `ENV WORKER_ROLES=conditions`. `railway.json`: Dockerfile build, `cronSchedule: "*/30 * * * *"`, `restartPolicyType: "NEVER"`. Check: `docker build --platform linux/arm64 -f apps/worker/Dockerfile .` and `--platform linux/amd64` both succeed (skip with a note if Docker isn't installed).
- [ ] **Step 6:** `.env.example`: `WORKER_ROLES`, the four `R2_*`, `SENTRY_DSN`, each with a one-line comment; `ALERTS_URL` for the web (Task 5). README: what it does, how to run locally, variables, memory figure, how the M3 `apiPublisher` will slot in.
- [ ] **Step 7:** Commit: `feat(worker): conditions run with last-good carry-over, R2 publisher and Sentry cron check-in`.

### Task 5: "Safety today" on the trail page

**Files:**
- Create: `apps/web/app/conditions/alerts.json/route.ts`, `apps/web/components/trail/safety-panel.tsx`, `apps/web/components/trail/lazy-safety.tsx`, `apps/web/lib/alerts.ts`, `apps/web/e2e/alerts-fixture.mjs`, `apps/web/e2e/alerts.spec.ts`
- Modify: `apps/web/app/(app)/trails/[slug]/page.tsx`, `apps/web/app/sw.ts`, `packages/core/src/messages/en-AU.trail.json`, `apps/web/playwright.config.ts`

**Interfaces:**
- Consumes: `trailSafety`, `alertsFileSchema`, `todayIn` (Task 2).
- Produces:
  - Route `GET /conditions/alerts.json`: fetches `ALERTS_URL` (default `https://tiles.trailaroo.com/conditions/alerts.json`) server-side, in-memory cache 60 s, validates with the schema, answers with `Cache-Control: public, max-age=60`; on upstream failure serves the cached copy (any age; the file's own times make it stale in the UI) or 503 `{"error":"unavailable"}`. Never invents a file.
  - `loadAlerts(): Promise<{ file: AlertsFile; offline: boolean } | undefined>` in `lib/alerts.ts` (fetch same-origin; `offline` when `navigator.onLine` is false).
  - `<LazySafety trail={SafetyTrail} />`: `next/dynamic` chunk, loaded right away (not when visible). The server renders the heading "Safety today" and a placeholder with the official links ("Checking alerts… NSW RFS, ACT ESA, NSW NPWS"), so a no-JS reader still has the sources.
- [ ] **Step 1: Strings** in `en-AU.trail.json`, using the mock-up's exact copy: fire rating names, "fire danger today", "No total fire ban", "Total fire ban today", "Tomorrow: {rating}", "Today's fire danger isn't in the latest data.", "Closed.", "Part of this track is closed.", "Park alert: check before you go.", "Coming up: {kind} from {date}.", "No alerts from NSW NPWS for this park.", "This trail isn't in a national park, so NPWS alerts don't cover it.", "Park closures aren't tracked here yet.", "Check ACT Parks", "Fire danger and park alerts aren't tracked here yet.", "Alerts may be out of date, last checked {ago}. Check the official site.", "You're offline. Last checked {ago}.", "We couldn't load alerts. Check the official sites.", "{n} more alerts for this park", "Read it on the NPWS site", "{source}, updated {time}", "{source}, posted {date}, until {date}, checked {time}", the kind labels and the three credit lines.
- [ ] **Step 2: Failing e2e** (`alerts.spec.ts`, `serviceWorkers: "block"` except the offline test). The stand-in serves a file chosen by `?state=` through a cookie the test sets; it fills times relative to now. On the fixture trail (NSW, in a park):
  - fresh, closure naming the park as a whole → "Closed." with "NSW NPWS" and a time in the same note; fresh and nothing matching → "No alerts from NSW NPWS for this park." with a time;
  - NPWS `lastGoodAt` 2 hours ago → "Alerts may be out of date, last checked 2 hours ago" and the page never contains "No alerts";
  - alert whose window ended 1 minute ago → not shown;
  - stand-in returns 503 and nothing is cached → "We couldn't load alerts"; never "No alerts";
  - an ACT trail (first trail whose `fireDistricts` includes "ACT") → ESA fire danger and "Park closures aren't tracked here yet.";
  - axe: no violations on the safety block in each state.
- [ ] **Step 3:** Run `pnpm build && pnpm e2e alerts`. Expected: FAIL.
- [ ] **Step 4:** Implement the route, panel and placement: the section goes right after the actions row and before the preview banner, so safety is above the fold on a phone. Times format in the trail's zone with the existing formatters; "{ago}" from `Intl.RelativeTimeFormat` the way the weather panel does it.
- [ ] **Step 5: Offline.** `sw.ts`: `/conditions/alerts.json` → `NetworkFirst` (`cacheName: "alerts"`, `networkTimeoutSeconds: 5`, `failOnBadStatus`, `ExpirationPlugin` 7 days). The panel shows "You're offline. Last checked {ago}." from the file's `lastGoodAt` and still hides expired alerts. e2e (with the service worker): open the fixture trail, wait for the `alerts` cache, go offline, reload, see the offline line and the last alerts; with the stand-in's alert set to end 1 minute after the cache was filled and the clock moved forward (`page.clock`), it's gone.
- [ ] **Step 6:** e2e pass; `pnpm test`, `pnpm typecheck`, `pnpm lint`. Measure first-load JS on the trail page (baseline doc method). Expected: ≤ 192.6 kB. Commit: `feat(web): Safety today on the trail page, with stale, offline and not-tracked states`.

### Task 6: Explore: badges, closures filter, closed pins

**Files:**
- Create: `apps/web/components/explore/alert-badge.tsx`
- Modify: `apps/web/app/(app)/explore-view.tsx`, `apps/web/components/explore/filters-sheet.tsx`, `apps/web/components/trail-map.tsx`, `apps/web/components/trail-card.tsx`, `packages/core/src/explore.ts` (`Filters.hideClosed: boolean`, URL param `open=1`), `apps/web/e2e/alerts.spec.ts`

**Interfaces:**
- Consumes: `loadAlerts` (Task 5), `trailSafety`, `isClosed` (Task 2).
- Produces: Explore loads alerts with a dynamic `import("@/lib/alerts")` after first paint. Card badge: "Closed" (danger) or "Park alert" (warning) with "NSW NPWS, {time}" inside the badge's accessible text; none while alerts are loading, failed or stale (a stale or failed state shows one line above the list instead: "Closures may be out of date" / "Closures couldn't be loaded", with the NPWS link). The filter chip "Hide trails with closures" sits in the Closures group; when alerts aren't loaded or are stale the chip is disabled with the note "Needs up-to-date closures", so it never silently hides nothing. Map: closed trails' start pins use a `closed` feature property and the danger ring style; legend line "Closed (NSW NPWS)".
- [ ] **Step 1: Failing e2e:** with a stand-in file closing the fixture trail's park: the fixture card shows "Closed" with "NSW NPWS"; turning on "Hide trails with closures" removes it and keeps a trail with only a park-wide notice; with a stale file the chip is disabled and the note shows.
- [ ] **Step 2:** Run. Expected: FAIL. **Step 3:** Implement. **Step 4:** e2e, unit tests (`matches` with `hideClosed`), typecheck, lint pass. Measure Explore first-load JS. Expected: ≤ 186.6 kB.
- [ ] **Step 5:** Commit: `feat(web): closure badges, "Hide trails with closures" and closed pins on Explore`.

### Task 7: SPEC, docs and the reviews

**Files:**
- Modify: `docs/SPEC.md`, `docs/perf/2026-11-28-m2-baseline.md`, `CLAUDE.md` (Commands: `pnpm worker:conditions`)

- [ ] **Step 1: SPEC.** Source table rows: the three exact feed URLs and licences from "What the feeds really are", with "poll every 30 minutes by the conditions worker; file at tiles.trailaroo.com/conditions/alerts.json". Models in use: the alert rules and thresholds (stale 60 min, track within 5 km, sort order). Decisions made (30 Nov 2026): NPWS JSON instead of RSS; headline-only until permission; park fire bans shown last; Sentry cron monitor; same-origin proxy for the file. Feature inventory: tick Weather (fire danger, official warnings) and Conditions official alerts; Explore filters note "open or closed done". Acceptance check M2 "Fire danger and park alerts…": tick only once the worker has run on Railway and the stale alert has fired once (see "Needs a person"); until then add "(built 30 Nov 2026; live once the maintainer sets up the Railway cron service)". Keep the M3 check "within 30 minutes" unticked.
- [ ] **Step 2:** Perf doc: "After M2 plan 5" row with both pages' numbers.
- [ ] **Step 3:** code-simplifier on the changed code, web-design-guidelines on the safety block and Explore changes, `/code-review`. Fix what they find; report each one's findings in the PR.
- [ ] **Step 4:** Ask the maintainer before pushing; open the PR with the cost line and the "Needs a person" list; post `@coderabbitai review`; fix the findings.

## Needs a person (the maintainer, after merge)

1. **Cloudflare:** an R2 API token with Object Read & Write on the tiles bucket only.
2. **Railway (VextoApps):** a new service from this repo, root `apps/worker/Dockerfile`, cron `*/30 * * * *`; variables `WORKER_ROLES=conditions`, `R2_ACCOUNT_ID`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`, `R2_BUCKET`, `SENTRY_DSN`. The web service needs no new variable (`ALERTS_URL` defaults to the CDN).
3. **Sentry:** create the project (free plan) and its DSN; the monitor appears after the first run. Check that the default alert emails you for failed and missed check-ins.
4. **NPWS:** send the republishing request, and mention the JSON API use.
5. **Check it live:** after a few runs, open a Royal National Park trail and an ACT trail; stop the Railway service for an hour and confirm the stale banner and the Sentry email. Then tick the M2 acceptance check.
