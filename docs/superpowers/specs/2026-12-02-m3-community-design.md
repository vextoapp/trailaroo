# M3 Community — design

Date: 2 Dec 2026 · Milestone: M3 (docs/SPEC.md > Build order) · Status: draft for approval

## Intent

M3 turns Trailaroo from a read-only trail guide into a community app. Hikers can sign in, rate and review trails with photos, save trails to lists, and post condition and water reports, and the community can fix trail info. Moderation keeps this safe, because wrong closures or fake reviews can get someone hurt (SPEC > Community, moderation, trust and safety). It ends at the gate: "browse, save and review work end to end on a phone".

Who it serves: hikers on the trail (fast posting, honest and expiring info), and contributors and moderators (clear queues, a logged decision for every action).

## Goals (the M3 acceptance checks)

1. Sign-in with passkey, magic link and Google works in the browser and in the installed app on iPhone and Android.
2. Trails move into Postgres + PostGIS behind the Hono API; the web app reads trails from the API.
3. A new user can post a review with photos in under 30 seconds.
4. The moderation queue, reports, trust levels and appeals work. Location data is removed from public photos.
5. Official alerts appear on the matching trails within 30 minutes.
6. Items moved from M2: ratings, the "highest rated" and "most reviewed" sorts, rating on cards, the rating filter, reviews and the AI review summary, save to a list, report a problem, community condition reports, community descriptions.

Feature inventory items M3 also delivers: 9. Community (reviews; photos; condition reports; water reports; suggest an edit; report content; reputation and moderation), 6. Saved (Favourites, Last viewed, custom lists that are private, shared by link or public, with cover and description), 10. Profile basics (photo, name, handle, bio, public lists and reviews; sign-in; data export and account deletion), Explore ranking by rating, and the wildflowers and wildlife chips once community tags exist.

## Non-goals (and where they land instead)

- Collaborative lists, following lists and users, likes and comments → M6 "Plan and social".
- Contributing new trails from recordings, popular times, heatmap, the reviewer's linked recording → M4/M6 (they need recordings).
- Offline sync of reviews and reports is *built* in M3 (every write goes through the outbox), but *checked* in flight mode in M5.
- Push notifications → M5. OSM upload of edits through the user's OSM account → M7. Conditions ingest endpoint, heartbeat and Pi failover → M7.
- Sign in with Apple → M8 (SPEC > Decisions).

## Anti-goals (a failure even if it works)

- Any paywall, upsell, ad tracker or third-party analytics.
- A community report that hides, outranks or outlives an official alert.
- A public photo that still carries GPS or camera metadata (except a trail photo the uploader pinned on purpose).
- Trail pages or Explore going over the 200 kB first-load JS budget, or slower, because of sign-in code.
- A review flow that needs more than one screen, or punishes people who are offline.
- A fresh clone that no longer runs with one command.

## Constraints

- CLAUDE.md non-negotiables and conventions: TypeScript strict, Zod at every boundary, i18n strings, UUIDv7, EPSG:4326, metres and seconds, WCAG 2.2 AA, offline-first, AGPL.
- Running costs near zero (SPEC > Decisions > Running costs). New services: Postgres with PostGIS and the API, both on Railway in the VextoApps workspace, about US$3–6 a month together while idle. AI (Claude Haiku) is capped at US$5 a month. Resend and Sentry on free tiers. No Redis or BullMQ yet: the two scheduled jobs (summaries, trust and expiry sweeps) run as Railway cron runs of the API image (`node dist/jobs.js summaries|sweeps`), which already has the database, photo store and AI cap; the conditions worker image stays small for the Raspberry Pi (changed during PR 12).
- First-load JS: trail page has 1.6 kB of headroom, Explore 10 kB. Everything for signed-in actions loads on tap.
- CodeRabbit's free plan gives about one review an hour across the repo. PRs are spaced accordingly.

## Approaches considered

**How trails move into Postgres and how the web reads them.**

- **A. Postgres is the source of truth, the web reads from the API at build and revalidate time (chosen).** The nightly pipeline still writes `packages/core/data/trails.json` through a reviewed PR, which keeps diffs readable and the ODbL dump simple. An import step (`pnpm db:import`), run on every API deploy, upserts that file into Postgres by OSM id, so community data (ratings, descriptions, tags) attached to a trail survives re-imports. Web pages fetch from the API on the server and stay static with incremental revalidation (5 minutes for trail pages and the Explore index). The service worker keeps working the same way. If the API is down, already-built pages keep serving. This meets the check literally and keeps pages fast.
- B. Keep the trail facts bundled in the web build and fetch only community data from the API. It's simpler and has no build-time dependency on the API, but it fails the check ("the web app reads from the API"), and ratings would have to be patched in on the client, which costs JS on Explore.
- C. The web app queries Postgres directly, with no API in between. It saves a service, but it breaks the public read API the spec promises and splits data access across two apps.

**Where the API runs.** As its own Railway service (`apps/api`, Hono on Node), as the stack says. Next.js rewrites `/api/*` to it, so the browser sees one origin. That keeps sign-in cookies first-party (Safari and installed PWAs drop third-party cookies), passkeys bound to trailaroo.com, and the service worker scoped correctly. The rejected alternative was mounting Hono inside a Next.js route handler: one fewer service (about US$1 a month), but it ties API deploys to web deploys and makes the public API a side door of the web app.

**AI screening.** Chosen by the maintainer on 2 Dec 2026: Claude Haiku screens new text and photos and suggests alt text, capped at US$5 a month. The fallback is $0 rules plus holding everything for a moderator.

## Decisions (made with the maintainer, 2 Dec 2026)

- AI checks: Claude Haiku (model `claude-haiku-5-5`), hard monthly cap US$5, tracked in Postgres. If the cap is reached or no key is set, content from people below Member level waits in the queue, and alt text is typed by hand. The same key runs the weekly review summaries.
- Collaborative lists, follows, likes and comments are M6. Account deletion and data export ship in M3 together with accounts.

## Builder's calls (stated so they can be corrected)

### Data and API
- New packages: `packages/db` (Drizzle schema, migrations, the trail import, seed) and `apps/api` (Hono, `@hono/zod-openapi`, OpenAPI at `/v1/openapi.json`). Public read routes under `/v1`. Auth under `/api/auth/*` (Better Auth).
- Tables in M3: `trails` (all current trail fields plus `rating_avg`, `rating_count`, `community_description`, `community_tags`), `trail_versions`, `users` plus Better Auth's tables, `reviews`, `photos`, `condition_reports` (also used for water reports, `kind = water`, pinned to a water POI id), `lists`/`list_items`, `edit_suggestions`, `reports`, `moderation_actions` (the decision log), `appeals`, `reputation_events`, `idempotency_keys`, `ai_usage`. Parks, POIs and segments stay inside the trail record (jsonb) for now; separate tables wait until something queries them.
- Local dev: `docker compose` runs `postgis/postgis:16`. `pnpm dev` starts it, migrates and imports, so a fresh clone is still one command (it needs Docker; the README says so). CI runs the same image as a service container.
- `pnpm db:migrate`, `pnpm db:seed` (a few test users and reviews, for local dev and e2e only).

### Sign-in
- Better Auth with the Drizzle adapter: passkeys (`@better-auth/passkey`, rpID `trailaroo.com`), magic link, and email OTP in the same email, so the installed iPhone app can sign in by typing the 6-digit code (a link from Mail opens in Safari, which has a separate cookie jar from the installed app). Google via OAuth.
- Emails go through Resend from `no-reply@trailaroo.com`. In dev and e2e they are written to a local outbox file that tests read; nothing is sent.
- New accounts get a handle (editable) and a display name. No phone number. Email is verified by signing in.
- Staff are listed in `STAFF_EMAILS` (env). Stewards are granted by staff in the moderation screen.

### Writing, offline outbox, idempotency
- Every client write goes into a Dexie outbox with a UUIDv7 idempotency key, then is sent to the API. The API stores the key with the response for 7 days and returns the stored response on a repeat. An outbox entry older than 6 days is never sent: the person sees it as "Not sent" with Send again (a new key) or Discard, so no replay can outlive its stored key and create a duplicate. Dexie and the write code load only on the first write action, never in first-load JS.
- Optimistic UI: the post shows at once as "Sending…", then "Waiting for a moderator" or "Posted".
- Rate limits are per user and per IP, stored in Postgres: for example 10 reviews, 20 photos and 20 reports an hour, stricter for New accounts.

### Trust and moderation (SPEC > Community, moderation)
- Levels 0 New, 1 Member, 2 Trusted, 3 Steward, Staff. They are computed from `reputation_events` and account age by a nightly sweep, and also re-checked at post time.
- New: the first 3 reviews and photos wait for a moderator; condition reports go live but show "unconfirmed". Member: instant publishing, unless the AI check flags something. Trusted: edits to descriptions and tags go live with a 48-hour review window; can confirm or clear condition reports. Steward: moderates the queue, marks official closures.
- Queue at `/moderation`: held, flagged and reported items, each with its reasons. Actions: approve, remove (with a reason), and for staff, ban. Every action is written to `moderation_actions`.
- Reports: anyone signed in can report a review, photo, condition report, description or user. Three reports from different people hide the item until it's reviewed, except safety reports (closures, hazards, water): those stay visible, marked "disputed", until a Trusted user or a Steward decides, because a wrongly hidden closure is the dangerous mistake.
- Appeals: the author sees removed items in "Your contributions" with the reason and can appeal once. Appeals go to a separate tab, decided by someone other than the original moderator where possible.
- Report a problem (on a trail): a short form (wrong info, closed, hazard, duplicate, other) that goes into the same queue.

### Reviews and ratings
- One review per user per trail per hike date: stars 1–5, an optional body, tags (from the trail tag set plus wildflowers and wildlife), conditions on the day, parking, difficulty felt, hiked-on date, activity, up to 5 photos.
- Designed to take under 30 seconds: one sheet with stars first, the date set to today, optional chips, and photos from the camera roll uploading in the background while the person types.
- The trail page shows the rating summary and the AI summary (hidden under 10 reviews), plus review search (text) and filters (stars, with photos, activity, recent). The first 10 reviews are server-rendered; the rest load on tap.
- `rating_avg` and `rating_count` are updated in the same transaction as an approved review. Explore gets rating on cards, a rating filter (3.5+, 4+, 4.5+), the "highest rated" sort (a Bayesian average, so 1 review of 5 stars doesn't beat 200 of 4.6), "most reviewed", and rating as a tie-breaker in search ranking.
- Community tags: a tag counts on the trail once 3 reviewers add it, shown with its source ("3 reviewers") and confidence. This unhides the wildflowers and wildlife chips per the 29 Nov decision.

### Photos
- Uploaded to the API (multipart, up to 15 MB, JPEG, PNG, WebP or HEIC). Sharp strips all metadata, makes 3 WebP sizes and a blurhash, and keeps the GPS point in the database only if the uploader ticks "pin to the trail". Originals go to a private R2 prefix; public variants go under `photos/` on the CDN.
- Licence choice: CC BY-SA 4.0 (the default) or CC BY 4.0. Alt text is required: prefilled with the AI suggestion when available, and editable.
- An e2e test downloads a public variant and checks it has no EXIF, XMP or GPS data.

### Lists
- Favourites (a system list) and custom lists: name, description, cover photo, private, shared by link or public. A save button on cards and the trail page opens a small sheet: tap to add to Favourites, or choose a list. The Saved tab follows the mock-up: Last viewed (on the device), Favourites, Lists. Custom routes and Downloads show as "coming in M4/M5" rows.
- Lists can be saved offline through the outbox.

### Condition and water reports
- Quick-tap types (muddy, flooded, snow, fallen tree, closed, overgrown, washed out, wildlife hazard, track markings missing), an optional note and photo, with an expiry by type (for example mud 3 days, fallen tree 14 days, closed until cleared by a Trusted user or a Steward). Water reports (tank empty, creek dry, water flowing, tank full) attach to a water point and expire after 7 days.
- Shown in the trail page's conditions block, always below official alerts, with who reported it and when, plus "Still there?" confirm and clear buttons. Water reports also show on water points on the trail map, with a text version in the facilities list.
- A sweep hides expired reports. They're also filtered by `expires_at` on read, so nothing shows past expiry even if the sweep is late.

### Suggest an edit and community descriptions
- "Suggest an edit" on the trail page: name, difficulty, description, closures and facilities (geometry and OSM fixes keep the existing "edit on OSM" link until M7). Suggestions go to the queue; Trusted users' description and tag edits go live with a review window. Accepted edits write a `trail_versions` row.
- An approved community description replaces "Generated from map data" and is labelled with its authors and CC BY-SA.

### AI review summary
- A `summaries` job runs weekly as a Railway cron. For each trail with 10+ approved reviews and new reviews since the last run, it asks Claude Haiku for 2–3 sentences with numbered citations, then checks that every citation points to a real review id before saving. It's labelled "Summary written by AI from N reviews", and every number links to its review. It counts toward the US$5 cap.

### Alerts (check 5)
- No new code path. M2's conditions worker already publishes every 30 minutes and the web matches alerts to trails. M3 adds an e2e test that matched alerts render on trail pages after a refresh, and the check is ticked once the Railway cron is running in production and a live alert has been seen on its trail within 30 minutes.

### Profile and account
- `/you` (the You tab) when signed in: photo, name, handle, bio, home area, public lists and reviews, "Your contributions" (with status and appeals), sign-in methods (add a passkey), data export (JSON of everything plus original photos as a zip link) and delete account (soft delete at once, hard delete within 30 days, reviews removed, as SPEC > Privacy requires). Public profile at `/u/[handle]`.

### UI and mock-ups first
- New mock-up screens before any app UI: sign-in sheet (passkey, Google, email with code), write-review sheet with photos, condition and water report sheet, report-a-problem and suggest-edit sheets, save-to-list sheet and list page, the review list with search and filters, the signed-in You tab with contributions, and the moderation queue with the appeals tab. `node docs/mockups/check.mjs` passes.

### Calls settled after the builder check
- **Builds need the API.** `pnpm dev`, CI and e2e start Postgres and the API before the web app. A web build that can't reach the API fails, rather than shipping an empty site. `trails.json` is not bundled as a fallback.
- **Signed-in state on static pages.** Pages stay static and cached for everyone. Sign-in sets a small readable cookie (`ta_signed_in=1`, no data in it). Only when it's present does a tiny island fetch `/v1/me/trail-state?slug=…` (saved lists, your review) after the page is idle. Sheets and write code load on tap. Signed-out visitors download nothing extra.
- **Import versus community edits.** The import owns the OSM fields: geometry, stats, OSM tags and the OSM name. Accepted community edits live in an `overrides` jsonb column, applied when trails are read. Re-imports never touch it. A geometry change from OSM writes a `trail_versions` row. A name override stays until a Steward clears it, and the suggest-edit sheet points name fixes to OSM first.
- **A community "closed" report** shows to everyone at once, because warning too early is safer than warning too late. It's styled as a community report ("Reported closed by a hiker · unconfirmed · 2 h ago"), never as official, and always sits below official alerts. A Trusted user or a Steward confirms or clears it. Only a Steward can mark an official closure.
- **Passkeys.** The rpID is the site's hostname (from `BETTER_AUTH_URL`), so passkeys work locally, on previews and on trailaroo.com. M8 adds related origins for the native app.
- **Photos.** One `photos` table with its own `moderationState`. Each photo belongs to one parent (a review, a condition report, or the user as an avatar or list cover). The database enforces one review per user, trail and hike date with a unique index. Last viewed stays on the device (localStorage, as today).
- **Account deletion.** Reviews, photos, reports and lists are deleted and ratings recomputed. Community descriptions and edits that are already published stay under their CC BY-SA licence, credited to "a former member", and the user is told this before deleting.
- **The 30 seconds** run from tapping "Write a review" while signed in to the post being accepted, for a brand-new (level 0) account. For that account, "accepted" means the "Waiting for a moderator" receipt, because its first reviews are held. Sign-in comes before that and isn't counted.

## Left to the builder

Exact copy and i18n keys, table column details beyond the above, rate-limit numbers, how the Bayesian prior is tuned, the AI prompts, and the component split.

## Needs the maintainer (cannot be done by Claude)

- Approve and create on Railway (VextoApps): a Postgres (PostGIS) service, the API service, and two cron runs of the API image (summaries weekly, sweeps nightly).
- Google Cloud OAuth client (client id and secret), Resend domain verification for trailaroo.com (DNS), an Anthropic API key with a spend limit, an R2 token for the photos prefix, and setting the env vars.
- Phone checks: sign-in in Safari and the installed app on iPhone, and in Chrome and the installed app on Android; a 30-second review with photos timed on a phone.
- The Railway conditions cron from M2 (needed for check 5).
