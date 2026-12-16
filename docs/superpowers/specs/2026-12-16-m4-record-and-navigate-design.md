# M4 Record and navigate — design

Status: draft for the maintainer's approval, 16 Dec 2026. Reads with docs/SPEC.md (Feature inventory > 3, PWA platform realities, Outdoor safety, Privacy, Data model, Acceptance checks > M4).

## Intent

M4 is when Trailaroo goes onto the trail with you. It does two jobs you can rely on:

- **Record:** it keeps the whole hike, with no lost points, even if the app crashes or reloads.
- **Navigate:** it follows a trail and warns you within 30 m if you leave it.

It's for ACT and NSW hikers who depend on it outdoors, so being honest about what a web app can't do (no GPS with the screen locked) matters as much as the features. Recordings are private and saved to your account as you go, so a lost or broken phone loses at most the stretch since you last had signal. The same uploads set up M7's overdue alert and live sharing.

## Goals (the M4 acceptance checks)

1. A 3-hour screen-on recording has no gaps, and killing the app mid-hike loses no points.
2. The off-route alert fires within 30 m of leaving the trail.
3. Gaps are detected, shown and repairable.
4. Items moved from M2:
   - a personal time estimate from your own pace
   - start navigation from a trail page
   - FIT export
   - popular times
   - the community heatmap
5. Trail accuracy from recordings: for at least 20 trails with recordings of the whole route, length within 2% and climb within 10%. Trails that miss are flagged for review, and only the comparison is stored.

Popular times, the heatmap and the accuracy check (parts of 4 and 5) are built and tested in M4 but can't show real results until enough people record, which is after launch. Their checks are ticked as "built, waiting for data", the same way earlier milestones handled live data.

## Non-goals (and where they land instead)

- **GPS with the screen locked or the app in the background:** M8 (the Capacitor app). M4 keeps every GPS read behind `LocationSource`, so the native source plugs in.
- **Trip plan, overdue alert, live location sharing, signal map:** M7 (Safety). M4's uploads give the server the last position with signal, which these will use. The "Tell someone my plan" and "Share live location" rows in the record mock-up are hidden until M7.
- **Downloading maps for offline use, and the flight-mode gate:** M5. In M4 the recorder and off-route checks work with no signal, but the map shows only the tiles already cached.
- **Sharing a recording, making it public, turning it into a public trail, likes and comments:** M6 (Plan and social). In M4 every recording is private to its owner.
- **Importing GPX, FIT or TCX from watches and other apps, and the share target:** M6. This matters for the climb part of the accuracy check (see the Accuracy section).
- **New map layers** (satellite, contours, public land, difficulty colouring): later milestones. M4 adds only the heatmap layer.

## Anti-goals (a failure even if it works)

- Losing points without telling the person, or showing distance we didn't record as if we had.
- Any recording, track or position seen by anyone but its owner without a yes (privacy by default).
- A home address readable from the heatmap or popular times.
- An alert that cries wolf every few minutes from GPS wobble, so people turn it off.
- A recorder that drains a phone flat in under 4 hours with the default settings.
- Any third-party service on the trail: tiles, routing and analytics stay ours (CLAUDE.md > Non-negotiables).

## Constraints

- **Offline-first:** recording, stats, off-route checks, gaps and the emergency screen work in flight mode. Uploads wait in the outbox.
- **Location:** all GPS goes through `LocationSource` in `apps/web/lib/location.ts`. Geometry is EPSG:4326, distances in metres, times in seconds, and formatting happens at the edge.
- **Writes:** every client write goes through the outbox (`apps/web/lib/outbox.ts`) with an idempotency key. IDs are UUIDv7, made on the phone.
- **Performance budget:** under 200 KB first-load JS excluding MapLibre. The recorder is lazy-loaded on the record route. Dexie already stays out of first-load JS.
- **Strings, accessibility, look:**
  - All strings through i18n.
  - WCAG 2.2 AA. Every map view has a text version: live stats, progress and gaps as text, and the off-route banner announced politely without stealing focus.
  - Mock-ups change first (docs/mockups/record.html exists).
- **Cost near zero:** a 3-hour hike at one point a second is about 10,800 points, about 1 MB in Postgres with its index. The nightly jobs run as Railway cron services from the API image, like the M3 jobs. The heatmap goes to R2 inside the free tier. Expected extra cost: under US$1 a month before launch.
- **Platform limits** (SPEC > PWA platform realities):
  - iPhone has no vibration, so alerts use sound and a banner.
  - Wake Lock needs iOS 18.4 or later.
  - There's no barometer in the browser.
  - Sound needs a tap first, so the Start button unlocks audio.

## Approaches considered

1. **Upload when you finish.** The whole hike stays on the phone until Finish. It's the simplest, but a lost or broken phone mid-hike loses everything.
2. **Upload in pieces as you go (chosen).** The same on-phone recorder, plus every few minutes, whenever there's signal, the newest points upload privately. A lost phone loses only the stretch since the last signal, and the server knows your last position with signal, which M7's overdue alert and live sharing need. It costs a bit more server work and tens of KB of mobile data an hour.
3. **Bring the Capacitor app forward from M8.** True background GPS, but it means the US$99-a-year Apple account, app-store review, two recording paths before the web one is proven, and changing a written decision.

The maintainer chose 2 on 16 Dec 2026.

## Decisions (made with the maintainer, 16 Dec 2026)

- Recordings upload privately to the person's account as they go (approach 2).
- Popular times, the heatmap and the accuracy check are built in M4, last, after the recorder and navigation pass the real-hike test. They're tested on generated tracks (real trail lines plus GPS wobble, timings and gaps) that live only in the test suite.
- **Contributing to popular times and the heatmap is opt-in.** People are asked once, after their first finished hike: "Add your hikes, without your name, to popular times and the heatmap? Your home area is always left out." The answer can be changed in settings, and the default is no.
- **What a yes covers** (decided after the builder check): all of the person's finished hikes, past and future, read live from the account setting at each nightly build. Turning it off drops all of them from the next build, so nothing stays in. Each hike's summary has a "Leave this hike out" switch, which sets that activity's `contributes` to false.
- Privacy zones (SPEC > Privacy) are built in M4, because the aggregates depend on them.

## Builder's calls (stated so they can be corrected)

### Location

- `LocationSource` gains `watch(onFix, onError): () => void`.
  - The browser source uses `watchPosition` with `enableHighAccuracy: true` and no rounding.
  - A fix carries lon, lat, altitude, accuracy, speed, heading and time.
  - "Near me" keeps its rounded one-off read.
- A **mock source** replays a GPX file at any speed, for Playwright and the dev server (CLAUDE.md > Tests: a recording flow with mocked GPS).
- **Fixes are filtered on the phone:**
  - fixes with accuracy worse than 50 m are kept but don't count towards distance
  - jumps faster than the family's glitch speed (below) are dropped as glitches
  - the first fix waits for accuracy within 30 m, or 20 seconds, whichever comes first
- **Presets per activity family** (SPEC > Activities; settled after the builder check). The activity picker offers all 20 activities, and each uses its family's preset:

  | Family | Auto-pause below | Glitch speed | Main stat | Sampling |
  | --- | --- | --- | --- | --- |
  | On foot | 1 km/h | 10 m/s (a sprinting runner) | Pace | Every fix |
  | Technical on foot | Off | 10 m/s | Time | Every fix |
  | Bike | 3 km/h | 25 m/s | Speed | Every fix |
  | Vehicle | Off | 60 m/s | Speed, drive time | One fix in 5 |
  | Snow | 1 km/h (snowshoe), off for skiing | 40 m/s | Speed and descent (snowshoe: pace) | Every fix |
  | Water and camp | Off | 10 m/s | Paddle speed | One fix in 5 |

  Camping's "nights" and climbing's "time at the crag" wait for M6. Off-route alerts default on for foot, bike and snowshoe, and off for the rest, where people rarely follow a line closely.
- **Battery saver** samples every 5 seconds instead of every second, by keeping one fix in five. The GPS chip stays on, because the web can't set a GPS rate. The real saving comes from the dim UI and pocket screen, and the setting is described honestly.

### The recorder on the phone

- **Dexie tables** in the existing `trailaroo` database (a new version):
  - `recordings`: id, trail id, activity type, state, started, paused spans, gaps, upload cursor
  - `points`: recording id, seq, t, lon, lat, ele, accuracy, speed
  
  Each point is written as it arrives, before anything else uses it.
- **States:** ready → recording ⇄ paused (by hand or auto) → finished.
  - On load, an unfinished recording resumes and adds a gap for the time it was away.
  - Only one recording can be active at a time.
- **Auto-pause:** on when moving slower than the family's auto-pause speed for 30 seconds, and resumes on the next fix above it. On by default where the family has one, and can be turned off on the ready screen.
- **Wake Lock** is on while recording, and taken again on `visibilitychange`, because browsers drop it when the page hides.
  - Where Wake Lock isn't supported, the ready screen says the screen may lock and the recording will then have gaps.
  - The one-screen explainer before the first recording is the mock-up's "Keep the app open" notice.
- **Gaps:** a gap is any stretch longer than 60 seconds with no fix while recording and not paused, or any time the page was hidden. It's stored with start and end times and positions.
- **Pocket screen:** black, large time and distance, and "tap to show the map" (as in the mock-up).
- **Battery estimate:** shown where the Battery Status API exists (Chrome on Android). Elsewhere the line is left out.

### Stats

- **Distance** sums the filtered fixes. Repaired gaps are added separately and marked "estimated" in the summary.
- **Moving time** leaves out paused and auto-paused time.
- **Pace** uses the last 5 minutes for the live display, and moving time for the summary.
- **Climb and descent:**
  - Live: GPS altitude smoothed with a 10 m hysteresis, labelled approximate.
  - Final summary: recomputed on the server from the Mapterhorn terrain model along the track, with the same hysteresis code as trail stats (`packages/core/src/elevation.ts`), so recordings and trails are measured the same way.
  - **Where the server gets terrain** (settled after the builder check): a second terrain extract for the region at zoom 12, the zoom the trail pipeline uses, built by `pnpm data:tiles` as `terrain-z12.pmtiles` and uploaded by the existing "Map tiles" Action to R2. Only the API reads it, by range requests, so the CDN's 512 MB cache limit doesn't apply. It's about 1 GB, inside R2's 10 GB free tier. The API decodes tiles with `sharp`. The API never calls Mapterhorn's public server.
  - Outside the region, or if the extract can't be read, the summary keeps the smoothed GPS climb and says so.
  - The web has no barometer, so this is the honest choice. The summary says which source it used.
- **Splits:** one per km (or mile, from settings), with time, pace and climb.

### Upload as you go

- **Start** creates the activity: `POST /v1/activities` with the phone's UUIDv7, trail id (optional), activity type and start time.
- **Every 2 minutes or 120 points**, whichever comes first, when online and signed in, the recorder sends `POST /v1/activities/:id/points` with `{ seq, points[] }` through the outbox.
  - Each chunk has its own idempotency key, and the server upserts by (activity id, seq), so retries and reordering are safe.
  - The server keeps `last_point_at` and `last_position` on the activity for M7.
- **Finish** sends `PATCH /v1/activities/:id` with the end time, the gap repairs, name and note. The server builds the track geometry and final stats. A finished recording with chunks still queued is "Uploading", and shows a count of what's left.
- **Signed out:** recording works, everything stays on the phone, and the summary asks the person to sign in to save it. After sign-in, the chunks go through the outbox.
- **Outbox entries expire after 6 days** (the idempotency window). A recording older than that is sent again from the Dexie `points` table, because `points` stays on the phone until the server confirms the finished activity.

### Server

- **Tables, as in the SPEC data model:**
  - `activities`: user, trail (optional), type, started, ended, duration, moving, distance, gain, loss, geom `LineStringZ`, gaps jsonb, source (`web`), climb source, last point and position, contributes boolean, visibility (`private` only in M4), deleted at
  - `activity_points`: activity, seq, t, lon, lat, ele, accuracy, speed, with primary key (activity, seq, index in chunk)
  
  An activity counts towards the aggregates only when the account's `contribute_aggregates` setting (default false) is on and the activity's own `contributes` (default true, the "Leave this hike out" switch) is on.

  It's one plain table for now: partitioning waits until there are millions of rows (recorded in SPEC as a decision).
- **Owner only:**
  - Every route checks the owner, and there's no public read in M4.
  - Activities and points are included in the M3 data export (as GPX and JSON) and in account deletion (removed with the account, as for reviews).
- **Routes:**
  - `POST /v1/activities`, `POST /v1/activities/:id/points`, `PATCH /v1/activities/:id` and `DELETE /v1/activities/:id`
  - `GET /v1/me/activities` (the logbook) and `GET /v1/activities/:id`
  - `GET /v1/activities/:id.gpx` and `.fit`
  
  Zod schemas and OpenAPI, as with the M3 routes.

### Navigation

- **Follow a trail:** from the trail page's "Start this trail" button (the M2 "start navigation" item), or by choosing a trail on the ready screen. The live map shows the trail, your track, position, heading and an accuracy circle.
- **Progress:** each fix is projected onto the trail line to show distance done, distance to go, time to go at your current moving pace, and "back before sunset" or how long after.
  - For loops and out-and-back trails, the projection only moves forward along the line, within a window of 300 m behind to 500 m ahead, so a trail that doubles back doesn't jump.
  - Sunset is worked out on the phone from the date and position (a small astronomy formula), so it works offline.
- **Off-route alert** (the check reads as "you're told by the time you're 30 m off"; settled after the builder check):
  - It fires when two fixes in a row, each with accuracy within 20 m, are more than 25 m from the trail line. At walking pace and one fix a second, that's at about 27 to 30 m from the trail.
  - It clears when one fix is back within 15 m.
  - Fixes with poor accuracy never trigger it, which keeps GPS wobble from crying wolf. Battery saver (one fix in 5) can fire up to about 35 m, and the setting says so.
  - The e2e walks the mock source off the trail and asserts the banner by 30 m with full sampling, and that a wobbling on-trail track (±15 m) never fires.
- **When it fires:**
  - a banner, as in the mock-up: "You're 40 m off the trail" and which way it is
  - a sound, through Web Audio, unlocked by the Start tap
  - vibration where supported (Android)
  
  No system notification, because the screen is on. "I'm going this way on purpose" silences it until you're back on the trail.
- **Route back:** "Route back to trail" draws a line to the nearest point on the trail, with distance and bearing. "Back to start" does the same to the first point of the recording.
  - A compass bearing to any tapped point uses the device's heading where available. On iOS that needs a permission, asked for on first use.
  - It's a straight line, not routed (routing is BRouter, M6).
- **Emergency screen** (from the mock-up), available offline:
  - Call 000
  - the 112 and PLB note
  - your position in decimal and degrees-minutes-seconds, with its accuracy
  - the nearest road access, which is the trail's start point and its distance back along the trail, when following one
  - "Send my position by text", which opens the messages app with the coordinates filled in

### Gaps: shown and repaired

- **During the hike:** the gap notice, as in the mock-up, when you come back to the app.
- **On the summary and map:** each gap is drawn dashed. The repair choices are:
  - **Follow the trail:** only when following a trail and both ends are within 50 m of it. It uses the trail line between the two projected points.
  - **Straight line**
  - **Leave the gap**
  
  Filled distance is marked estimated.
- A repair changes the summary and geometry only. The raw points are never changed.

### After the hike

- **Summary:** time, moving time, distance (with estimated distance shown apart), climb and descent (with their source), the elevation profile (reusing the trail page's component), splits, the map and gaps.
- **Edit:** name, activity type, note and delete. Trimming the start and end waits for M6.
- **Privacy:** the summary says "Only you can see this". The first finished hike asks the contribute question.
- **Logbook:** on the You tab, a list of your activities, newest first, with date, trail, distance and time. It has a text-first layout (the SPEC's Activity section). Year stats and the calendar heatmap wait for M6.
- **Export:** GPX and FIT for your own recordings. FIT for trails too (the M2 "FIT export" item, as a FIT course file) next to the existing GPX and KML. The FIT encoder library is chosen at plan time, with Context7 (Garmin's own `@garmin/fitsdk` first).

### Waypoints and photos during the hike

- **Waypoint:** saves the current point with an optional name, kept in Dexie with the recording and uploaded with it.
- **Photo:** opens the camera, then the photo goes to the private bucket as an activity photo pinned to the point (not a review photo, so it isn't moderated and isn't public).
  - Photos upload after the hike, or on Wi-Fi if the browser can tell.
  - The existing photo pipeline handles resizing and strips location from any public copy. There are no public copies in M4.

### Personal time estimate

- **From your own finished recordings** of at least 3 km with no unrepaired gaps: the median ratio of your moving time to the SPEC's time model for those recordings. It needs at least 2 hikes, and only uses the last 12 months.
- **On the trail page**, signed in: "About 2 h 40 min at your pace". When there aren't enough hikes, it shows the normal estimate and "Record 2 hikes to see your own time". Worked out on the server (`GET /v1/me/pace`) and cached on the phone for offline use.

### Privacy zones

- **In settings:**
  - Add a zone by placing it on the map, or with "use where I am now".
  - The radius defaults to 500 m and can be 200 m to 1 km.
  - A zone can be saved by name, such as Home or Work.
  - Stored on the server, and only the owner can see it.
- **Before your track counts towards any aggregate,** the parts inside any of your zones are cut out. Until you set a zone, the first and last 500 m of each contributed track are also cut out, because a hike that starts at home would otherwise show where you live. That's stricter than the SPEC, which only names home and saved places.

### Popular times

- **Nightly job:**
  - Counts finished, contributed activities that followed a trail and covered at least half of it.
  - Groups them by trail, day of the week and start hour, in the trail's local time (Australia/Sydney), over the last 12 months.
  - Writes the `popular_times` table with `sample_n`, the number of distinct people.
- **Threshold (SPEC > Privacy):**
  - Nothing shows until at least 20 different people have contributed to the trail.
  - Then each hour shows only when at least 20 people are in that hour.
  - Other hours show as "not enough hikes".
  - This follows the SPEC exactly, and will be sparse for a long time.
- **On the trail page:** a bar chart for each day, with a table as the text version, labelled "From N people's hikes".

### Heatmap

- **Nightly job:**
  - Takes contributed, finished activities from the last 24 months, with privacy zones cut out.
  - Counts distinct people for each map cell, at zoom levels 10 to 14 (about 150 m to 10 m cells).
  - Leaves out any cell with fewer than 20 people.
  - Writes a PMTiles file to R2 (`heatmap/heatmap.pmtiles`), replacing the old one.
  - Railway cron, from the API image. R2 writes stay in the free tier.
- **On the map:** a "Heatmap" toggle in the map's layer control, off by default, credited "Trailaroo hikers". The text version is a note on the trail page: "Popular with hikers" or nothing.
- **Tile format** (raster or vector) is left to the builder; vector, if small enough, keeps the colours themeable.

### Accuracy check

- **Which recordings qualify:** a finished recording qualifies when it followed a trail, covered at least 95% of it, had no gaps longer than 2 minutes, and had a median accuracy within 15 m.
- **Nightly job:**
  - For each trail with at least one qualifying recording, takes the median recorded length across them and compares it with the trail's length.
  - If the median misses by more than 2% across 3 or more recordings, the trail goes into the moderation queue as an "accuracy" flag, with the numbers.
  - Stored: trail, recording count, median ratio, date. No track, no person.
- **Where flags go** (settled after the builder check): a small `trail_accuracy` table (trail, recording count, median ratio, checked at, state open or dismissed), shown as a "Trails to check" section on the moderation page. A steward fixes the trail through the existing community override, or dismisses the flag. It doesn't use `reports`, which needs a person who reported it.
- **Climb isn't checked from web recordings,** because they have no barometer and their climb comes from the same terrain model as the trail, so comparing would prove nothing. Climb is checked once barometric sources exist: FIT imports from watches (M6) or the native app (M8). The SPEC check says this already ("climb judged on barometric recordings only"), so in M4 it's ticked for length, with climb noted as waiting.

### UI and mock-ups first

- **Mock-ups before code,** in docs/mockups:
  - the existing record.html, updated: M7 rows hidden, auto-pause, gap on the map
  - a new activity summary (summary.html)
  - the logbook on the You page
  - privacy zones in settings
  - the contribute question
  - popular times and "at your pace" on trail.html
  - the heatmap toggle
- **frontend-design** for the new screens. Large tap targets on the trail (`--tap-trail`), and readable in direct sun.

### Order of work (one PR each, small)

1. Mock-ups.
2. `LocationSource.watch` and the mock source, the recorder on the phone (Dexie, states, Wake Lock, gaps, crash resume) and the record screen, with no upload yet.
3. Server activities, upload as you go, finish, summary, logbook, delete, export (GPX, FIT).
4. Navigation: follow a trail, progress, off-route, route back, gap repair, emergency screen, pocket screen, battery saver.
5. **The maintainer's real-hike gate:**
   - a 3-hour hike with the screen on, on an iPhone and an Android phone
   - force-quit the app once mid-hike
   - walk 50 m off the trail once
   - close the app once to make a gap
6. Personal pace, "Start this trail" wiring, FIT for trails.
7. Privacy zones and the contribute question.
8. Popular times, the accuracy check, the heatmap.

### Tests

- **Vitest:**
  - fix filtering
  - distance, moving time and auto-pause
  - projection onto loops and out-and-back trails
  - the off-route rule (including wobble that must not fire)
  - gap detection and repair
  - splits
  - the sunset formula
  - chunking and replay
  - privacy-zone cutting (including the first and last 500 m)
  - popular-times and heatmap thresholds
  - accuracy-check qualifying
  - the pace estimate
- **Playwright with the mock source:**
  - a full recording flow, and reloading mid-recording loses no points
  - going off route shows the banner within the rule
  - offline recording, then reconnecting uploads every chunk exactly once
  - gap repair
  - FIT and GPX downloads parse
  - axe on every new screen
- **API tests:** owner-only access, idempotent chunk upserts, deletion with the account, and export.

## Left to the builder

- The FIT library, the heatmap tile format, and the exact Dexie schema version.
- Chunk timing within "about 2 minutes".
- How the off-route sound sounds (short and distinct).
- Copy, within the mock-ups and i18n.

## Needs the maintainer (cannot be done by Claude)

- **The real-hike gate (step 5)** on real phones, outdoors.
- **Approving the mock-ups** before code.
- **Merging each PR.** The new Railway cron services for the three nightly jobs come with step 8, and their cost is stated in that PR.

## How it connects to the agent

Read-only, later: the agent could fetch your logbook (`GET /v1/me/activities` with a narrow token) to post a weekly hike summary to Telegram. It gets no write access and no other people's data. This is not built in M4.
