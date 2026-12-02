# M3 Community Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans (native, chosen by the starting session: one session, PRs in order, a fresh reviewer only for safety-critical tasks). Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Accounts, Postgres + API, reviews with photos, ratings, lists, condition and water reports, community edits and moderation, so that "browse, save and review work end to end on a phone".

**Architecture:** Postgres + PostGIS (`packages/db`, Drizzle) is the source of truth, filled from the reviewed `trails.json` by an import run on every API deploy. `apps/api` (Hono + zod-openapi + Better Auth) serves `/v1/*` and `/api/auth/*`. The web app rewrites `/api/*` and `/v1/*` to it (same origin), reads trails from it on the server with 5-minute revalidation, and sends every write through a lazily loaded Dexie outbox with idempotency keys.

**Tech Stack:** Next.js 16, Hono on Node 24, Drizzle ORM + drizzle-kit, Postgres 16 + PostGIS 3 (`postgis/postgis:16-3.5`), Better Auth (+ `@better-auth/passkey`, magicLink, emailOTP, Google), Resend, sharp, Dexie, `@anthropic-ai/sdk` (`claude-haiku-5-5`), Vitest, Playwright + axe, Biome.

**Spec:** `docs/superpowers/specs/2026-12-02-m3-community-design.md` (with `docs/SPEC.md` > M3 Community, Community/moderation, Privacy).

## Global Constraints

- Look up every library API in Context7 before writing it (Better Auth, Drizzle, Hono, zod-openapi, Dexie, Anthropic SDK, Resend, sharp).
- TypeScript strict, no `any`; Zod at every boundary (client code uses `zod/mini` through `@trailaroo/core/client`); every user-facing string through i18n; ids UUIDv7; geometry EPSG:4326; metres and seconds.
- First-load JS (gzip, MapLibre subtracted): trail page and Explore stay under 200 kB. Trail page headroom today is 1.6 kB. All sign-in, write, Dexie and sheet code loads on tap. Measure after every UI PR the way `docs/perf/2026-11-28-m2-baseline.md` says.
- Never call public OSM, Overpass or Nominatim. No third-party analytics. Safety info (official alerts) always above and never hidden by community reports.
- Every write: Dexie outbox → `POST` with `Idempotency-Key` header → API returns the stored response on a repeat.
- Fresh clone: `pnpm install && pnpm dev` works (needs Docker for Postgres). `.env.example` stays current.
- Per PR: `pnpm lint`, `pnpm typecheck`, `pnpm test`, `pnpm mockups:check`, `pnpm build`, `pnpm e2e` (axe on every new screen) green; then code-simplifier, web-design-guidelines on changed UI, `/code-review`; open PR, post `@coderabbitai review` (space requests about an hour apart), fix findings, ask the user before merging.
- Ask the user before creating anything on Railway (VextoApps only), setting env vars, deploying or merging.

## Review Focus

1. **Photo with GPS in EXIF/XMP, HEIC from an iPhone, or a 15 MB+ file** → public variants carry no metadata, HEIC converts, oversize is refused with a clear message. Pinned by Task 7.2 tests.
2. **The same write sent twice (flaky signal, outbox replay, double tap)** → exactly one review/report/list item, same response. Pinned by Task 5.1 and 6.2 tests.
3. **An expired condition report or a community "closed" report next to an official alert** → expired never shows (filtered on read, not only by sweep); official alerts always sort above. Pinned by Task 9.2 tests.
4. **A signed-out or offline person taps Write a review / Save** → sign-in sheet opens (online) or the write is queued with "Will send when online" (signed in, offline); nothing is lost. Pinned by Task 5.3 and 8.2 e2e.
5. **The API is down while someone browses** → built trail pages and Explore still serve their last good copy; write buttons say they can't send right now. Pinned by Task 3.2 test.

---

## PR 1 — Mock-ups for M3 (branch `m3/1-mockups`)

### Task 1.1: New screens in docs/mockups

**Files:**
- Create: `docs/mockups/sign-in.html`, `docs/mockups/review.html` (write-review sheet + review list with search/filters), `docs/mockups/report.html` (condition, water, report-a-problem, suggest-edit sheets), `docs/mockups/list.html` (save-to-list sheet + one list page), `docs/mockups/moderation.html` (queue, appeals tab, decision log)
- Modify: `docs/mockups/trail.html` (save button state, rating, community conditions under official ones, "Suggest an edit", "Report a problem"), `docs/mockups/saved.html`, `docs/mockups/profile.html` (signed-in You: contributions with status and appeal, passkeys, export, delete), `docs/mockups/explore.html` (rating filter, highest rated / most reviewed sorts), `docs/mockups/index.html` (links), `docs/mockups/data.js` (sample reviews/reports)

- [ ] **Step 1:** Load frontend-design; build each screen with existing tokens and components (`tokens.css`, `mockups.css`), light and dark, 375 px and desktop.
- [ ] **Step 2:** Write-review sheet: stars first, date defaults to today, optional chips, photo picker with alt text and licence, one Post button; sign-in sheet: passkey, Google, email → 6-digit code field plus "or tap the link in the email".
- [ ] **Step 3:** Run `node docs/mockups/check.mjs`. Expected: all checks pass (contrast, no external calls, links).
- [ ] **Step 4:** Show the user screenshots of the new screens (this is the one UI checkpoint; continue unless they object). Commit `docs(mockups): M3 community screens`.

### Task 1.2: Design doc and SPEC decisions
- [ ] Commit the design doc; add rows to SPEC > Decisions made (AI checks via Haiku capped US$5, API as its own service behind same-origin rewrites, magic link + code, lists/social split with M6). Open PR 1.

---

## PR 2 — Postgres and the API (branch `m3/2-db-api`)

### Task 2.1: `packages/db` schema, migrations, local Postgres

**Files:**
- Create: `docker-compose.yml` (service `db`, image `postgis/postgis:16-3.5`, port 5432, volume), `packages/db/package.json` (`@trailaroo/db`), `packages/db/drizzle.config.ts`, `packages/db/src/schema/*.ts` (one file per area: `trails.ts`, `auth.ts`, `community.ts`, `moderation.ts`, `ops.ts`), `packages/db/src/client.ts`, `packages/db/src/geometry.ts` (custom Drizzle types `lineStringZ`, `point` in 4326), `packages/db/migrations/*`, `packages/db/test/*.test.ts`
- Modify: `package.json` (scripts `db:up` = `docker compose up -d --wait db`, `db:migrate`, `db:import`, `db:seed`; `predev` runs `db:up && db:migrate && db:import`), `.env.example` (`DATABASE_URL=postgres://trailaroo:trailaroo@localhost:5432/trailaroo`), `turbo.json`, `README.md` (Docker needed)

**Interfaces — Produces:**
- `createDb(url: string): Db` and `type Db` from `@trailaroo/db`
- Tables (Drizzle names): `trails` (`id uuid pk`, `osmId bigint unique`, `slug text unique`, `data jsonb` (the full `Trail` record), `geom lineStringZ`, `start point`, `ratingAvg real`, `ratingCount int`, `communityDescription jsonb null`, `communityTags jsonb`, `status`, timestamps), `trailVersions`, `reviews`, `photos`, `conditionReports`, `lists`, `listItems`, `editSuggestions`, `reports`, `moderationActions`, `appeals`, `reputationEvents`, `idempotencyKeys`, `rateEvents`, `aiUsage`, plus Better Auth tables generated by its CLI (`user` extended with `handle`, `bio`, `homeArea`, `trustLevel`, `role`, `deletedAt`).
- Every user-generated table has `createdAt`, `updatedAt`, `deletedAt`, `visibility`, `license`, `moderationState` (`pending | live | hidden | removed`).

- [ ] **Step 1:** Test `packages/db/test/migrate.test.ts`: after `migrate()` on a fresh database, `SELECT postgis_version()` succeeds and every table above exists. Tests use `TEST_DATABASE_URL` (skip with a clear message if unset locally; CI sets it).
- [ ] **Step 2:** Run it; expect FAIL. Write schema + `drizzle-kit generate`; run; expect PASS.
- [ ] **Step 3:** Commit `feat(db): Postgres + PostGIS schema and migrations`.

### Task 2.2: Trail import

**Files:** Create `packages/db/src/import-trails.ts`, `packages/db/test/import-trails.test.ts`

**Interfaces — Produces:** `importTrails(db: Db, file: TrailFile): Promise<{ added: number; updated: number; closed: number }>`

- [ ] **Step 1:** Tests: importing the real `trails.json` gives one row per trail with matching slug and length; importing twice changes nothing; a trail whose `ratingAvg`/`communityDescription` was set keeps them after a re-import with new geometry and gets a `trailVersions` row; a trail missing from the new file becomes `status = 'closed'` (not deleted, so reviews keep their trail).
- [ ] **Step 2:** Implement as one transaction, upsert by `osmId`. Run; PASS. Commit.

### Task 2.3: `apps/api` read routes

**Files:**
- Create: `apps/api/package.json` (`@trailaroo/api`), `apps/api/src/app.ts` (`createApp(deps): OpenAPIHono`), `apps/api/src/main.ts` (Node server, `PORT`), `apps/api/src/routes/trails.ts`, `apps/api/src/routes/health.ts`, `apps/api/Dockerfile`, `apps/api/test/trails.test.ts`
- Modify: `.github/workflows/ci.yml` (service `postgis/postgis:16-3.5`, `DATABASE_URL`, `TEST_DATABASE_URL`, run `db:migrate` + `db:import` before tests and e2e), `.env.example` (`API_URL=http://localhost:3200`)

**Interfaces — Produces (public, OpenAPI documented):**
- `GET /v1/trails` → `{ importedAt, trails: ExploreTrailRow[] }` (the fields Explore uses today plus `ratingAvg`, `ratingCount`, `communityTags`), `Cache-Control: public, max-age=300`
- `GET /v1/trails/:slug` → `TrailDetail` (the `Trail` record + ratings + community description + photos)
- `GET /v1/trails/:slug/related`, `GET /health` → `{ ok, db }`, `GET /v1/openapi.json`

- [ ] **Step 1:** Tests with Hono's `app.request()`: `/v1/trails` returns every published trail with `ratingCount = 0`; `/v1/trails/<known slug>` matches `trails.json`; unknown slug → 404 JSON `{ error: "not_found" }`; `/health` reports `db: true`.
- [ ] **Step 2:** Implement; responses validated by the zod-openapi schemas. PASS. Commit.
- [ ] **Step 3:** Open PR 2. After merge, **ask the user** to approve creating, in Railway VextoApps: a PostGIS Postgres service and an `api` service (Dockerfile, pre-deploy `pnpm db:migrate && pnpm db:import`, private networking to Postgres), stating about US$3–6/month.

---

## PR 3 — The web app reads trails from the API (branch `m3/3-web-api`)

### Task 3.1: Server-side trail client

**Files:**
- Create: `apps/web/lib/api.ts`
- Modify: `apps/web/next.config.ts` (rewrites `/api/:path*` and `/v1/:path*` → `${API_URL}`), every importer of `@trailaroo/core/trails` (`app/page.tsx`, `explore/page.tsx`, `trails/[slug]/page.tsx`, `route.gpx`, `route.kml`, `cover.png`, `trails.geojson/route.ts`, `weather/[cell]/route.ts`, `components/trail-card.tsx`, `components/trail/related.tsx`), `playwright.config.ts` (start the API on 3200 as a webServer, against the CI database)

**Interfaces — Produces:** `listTrails(): Promise<TrailIndex>`, `getTrail(slug): Promise<TrailDetail | undefined>`, `getRelated(slug)`, all `fetch(…, { next: { revalidate: 300, tags: ["trails"] } })`. `generateStaticParams` reads `listTrails()`; `dynamicParams = true` so new trails appear without a rebuild.

- [ ] **Step 1:** Change call sites to the async functions; keep `@trailaroo/core/trails` only for the pipeline and the import.
- [ ] **Step 2:** Existing e2e suite passes unchanged (`pnpm build && pnpm e2e`). Commit.

### Task 3.2: API outage
- [ ] **Step 1:** e2e `api-down.spec.ts`: with the API stopped after build, `/explore` and a built trail page still return 200 with content. Implement: if the build cannot reach the API, the build fails (no empty site is ever deployed); at runtime a failed revalidation keeps the last copy (Next's default; the test pins it).
- [ ] **Step 2:** Measure first-load JS (trail, Explore) — expect unchanged. Open PR 3. After merge and API live: ask the user to set `API_URL` on the web service.

---

## PR 4 — Sign-in (branch `m3/4-auth`) — fresh reviewer (security)

### Task 4.1: Better Auth on the API

**Files:** Create `apps/api/src/auth.ts`, `apps/api/src/email.ts` (Resend in production, `.data/outbox/*.json` in dev/test), `apps/api/src/emails/sign-in.tsx` (text + HTML: link and 6-digit code), `apps/api/test/auth.test.ts`. Modify `apps/api/src/app.ts` (mount `/api/auth/*`), `.env.example` (`BETTER_AUTH_SECRET`, `BETTER_AUTH_URL`, `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `RESEND_API_KEY`, `EMAIL_FROM=Trailaroo <no-reply@trailaroo.com>`, `STAFF_EMAILS`).

**Interfaces — Produces:** `auth` (Better Auth instance: drizzle adapter, `passkey({ rpID, rpName: APP_NAME })`, `magicLink`, `emailOTP`, Google), `requireUser(c): User` and `optionalUser(c)` Hono middleware; new users get `handle` (from name/email, unique), `trustLevel = 0`, `role = 'staff'` if their email is in `STAFF_EMAILS`.

- [ ] **Step 1:** Tests: requesting sign-in writes one outbox email with a link and a 6-digit code; verifying the code creates a session cookie (`HttpOnly`, `Secure` in production, `SameSite=Lax`); a used or 10-minute-old code fails; 5 wrong codes lock that code; a session for a deleted user is refused.
- [ ] **Step 2:** Implement; PASS; commit.

### Task 4.2: Sign-in UI and the You tab
**Files:** Create `apps/web/components/auth/sign-in-sheet.tsx` (lazy), `apps/web/lib/auth-client.ts` (lazy), `apps/web/app/(app)/you/page.tsx`, `apps/web/e2e/auth.spec.ts`. Modify `components/header.tsx` (You tab), i18n messages.
- [ ] **Step 1:** e2e: sign in by email code (read from the outbox file) on phone and desktop; sign out; the You page shows name and handle; axe clean; a passkey added via Playwright's virtual authenticator (CDP `WebAuthn.addVirtualAuthenticator`) signs in after sign-out.
- [ ] **Step 2:** Implement; PASS; measure first-load JS (no change expected). Open PR 4. Ask the user to create the Google OAuth client, verify trailaroo.com in Resend, and set the env vars.

---

## PR 5 — Writing safely: outbox, idempotency, limits, trust, AI screen (branch `m3/5-writes`) — fresh reviewer

### Task 5.1: Idempotency and rate limits (API)
**Files:** Create `apps/api/src/middleware/idempotency.ts`, `apps/api/src/middleware/rate-limit.ts`, tests.
**Produces:** `idempotent()` middleware (requires `Idempotency-Key` UUID on every mutating `/v1` route; stores `{userId, key, status, body}` 7 days); `rateLimit(kind: "review" | "photo" | "report" | "list" | "edit", perHour: number)`.
- [ ] Tests: same key twice → one row, identical response; same key from another user → 409; missing key → 400; 11th review in an hour → 429 with `Retry-After`. Implement; PASS; commit.

### Task 5.2: Trust levels and content checks
**Files:** Create `packages/core/src/trust.ts`, `apps/api/src/moderation/screen.ts`, `apps/api/src/moderation/ai.ts`, tests.
**Produces:**
- `trustLevel(input: { emailVerified: boolean; accountAgeDays: number; approved: number; upheldReports: number; role: Role }): 0 | 1 | 2 | 3 | "staff"` — Member at verified + 7 days + 3 approved; Trusted at 25 approved and 0 upheld reports; Steward only by role.
- `screen(item: { kind; text?; imageWebp? ; author }): Promise<{ state: "live" | "pending"; reasons: string[]; altText?: string }>` — rules first (links, repeated text, blocklist), then Haiku if `ANTHROPIC_API_KEY` is set and this month's `aiUsage` is under `AI_MONTHLY_CAP_USD=5`; New users' first 3 reviews/photos always `pending`.
- [ ] Tests: the trust-level table above row by row; cap reached → no AI call and New user content `pending`; Haiku "flag" → `pending` with its reason; AI error → `pending` (fail closed), never `live`. AI calls mocked. Implement; PASS; commit.

### Task 5.3: Client outbox
**Files:** Create `apps/web/lib/outbox.ts` (lazy; Dexie db `trailaroo`, table `outbox`), `apps/web/lib/write.ts`, `apps/web/components/sending-status.tsx`, tests (Vitest with `fake-indexeddb`).
**Produces:** `enqueue(req: { method; path; body }): Promise<{ key: string }>`, `flush(): Promise<void>` (in order, on `online` and on app start, retry with backoff, drops on 4xx except 401/429; an entry older than 6 days is never sent and shows "Not sent" with Send again (new key) or Discard), `useOutboxStatus(key)`.
- [ ] Tests: queued while offline then flushed once when online; 401 keeps it and opens sign-in; 409/400 drop it and surface the error. Implement; PASS; commit. Open PR 5.

---

## PR 6 — Reviews and ratings (branch `m3/6-reviews`)

### Task 6.1: Rating maths (core)
**Files:** `packages/core/src/ratings.ts`, test. **Produces:** `bayesian(avg, count, prior = { mean: 4.2, weight: 5 }): number`; `communityTags(reviewTags: string[][], min = 3): { tag; count }[]`; Explore `Sort` gains `"rating" | "reviews"`; `Filters` gains `minRating?: 3.5 | 4 | 4.5`; `rank()` uses rating as a tie-breaker.
- [ ] Tests: 1×5★ ranks below 200×4.6★; a tag on 2 reviews isn't counted, on 3 is; filter 4+ excludes unrated trails. Implement; PASS; commit.

### Task 6.2: Review API
**Files:** `apps/api/src/routes/reviews.ts`, test. **Produces:** `POST /v1/trails/:slug/reviews` (body: `rating 1–5`, `body ≤ 5000`, `tags[]`, `conditions[]`, `parking`, `difficultyFelt`, `hikedOn` (not in the future), `activity`, `photoIds[] ≤ 5`), `GET /v1/trails/:slug/reviews?q=&stars=&withPhotos=&activity=&cursor=`, `DELETE /v1/reviews/:id` (own).
- [ ] Tests: one per user/trail/hikedOn (second → 409 `already_reviewed`); approving updates `ratingAvg`/`ratingCount` in the same transaction; pending reviews visible only to their author; `q=mud` matches body text (Postgres full text); idempotent repeat returns the same review. Implement; PASS; commit.

### Task 6.3: Review UI and Explore ratings
**Files:** `apps/web/components/trail/reviews.tsx` (server-rendered first 10 + summary slot), `apps/web/components/trail/write-review-sheet.tsx` (lazy), `apps/web/components/trail/review-filters.tsx` (lazy), Explore: `filters-sheet.tsx`, `explore-view.tsx`, `trail-card.tsx`, `apps/web/e2e/reviews.spec.ts`.
- [ ] **Step 1:** e2e: a brand-new account posts a 4★ review (no photos yet: PR 7 adds them) and sees "Waiting for a moderator"; a Member's review shows on the trail page; **timed: from tapping "Write a review" to the accepted receipt in under 30 s with scripted input** (guards the flow length; the human phone test is the real check); Explore "Highest rated" puts the reviewed trail first; rating filter 4+ shows it; axe clean on the sheet.
- [ ] **Step 2:** Implement per the mock-ups; PASS; measure first-load JS (trail ≤ 200 kB — if over, move the rating summary to server-only markup). Commit. Open PR 6.

---

## PR 7 — Photos (branch `m3/7-photos`) — fresh reviewer (privacy)

### Task 7.1: R2 storage adapter
**Files:** `apps/api/src/storage.ts` (aws4fetch, as the worker does; local `.data/photos` when R2 vars are empty), test. **Produces:** `putPublic(key, bytes, type)`, `putPrivate(key, bytes, type)`, `publicUrl(key)`; env `R2_PHOTOS_BUCKET`, `R2_PRIVATE_BUCKET`, `PHOTOS_PUBLIC_URL`.

### Task 7.2: Upload pipeline
**Files:** `apps/api/src/photos/process.ts`, `apps/api/src/routes/photos.ts`, fixtures `apps/api/test/fixtures/gps.jpg`, `iphone.heic`, tests.
**Produces:** `processPhoto(bytes): Promise<{ variants: { w: 400 | 960 | 1600; webp: Buffer }[]; blurhash; width; height; exifPoint?: [lon, lat]; takenAt? }>`; `POST /v1/photos` (multipart: file, `trailSlug`, `license: "CC-BY-4.0" | "CC-BY-SA-4.0"`, `altText` 1–250 chars, `pinToTrail: boolean`) → `{ id, urls, moderationState }`; `GET /v1/photos/alt-suggestion` is folded into the screen result.
- [ ] Tests: every variant from `gps.jpg` has no EXIF, XMP, IPTC or ICC GPS (checked with `sharp().metadata()` and a byte scan for `Exif`/`GPS`); `exifPoint` stored only when `pinToTrail`; HEIC converts; 16 MB → 413; non-image → 415; orientation applied before stripping. Implement; PASS; commit.

### Task 7.3: Photo UI
- [ ] Photo picker in the review sheet (uploads start on pick, via the outbox for metadata and a direct upload for bytes, retried), alt text prefilled from the AI suggestion, licence select; review photos on the trail page with credit and licence. e2e: a brand-new account posts a review with 2 photos (fixtures) in under 30 s to the accepted receipt; upload, then fetch the public 960 px URL and assert no `Exif` marker. Open PR 7. Ask the user for the R2 photos bucket/token.

---

## PR 8 — Lists and Saved (branch `m3/8-lists`)

### Task 8.1: Lists API
**Files:** `apps/api/src/routes/lists.ts`, test. **Produces:** `GET /v1/me/lists`, `POST /v1/lists` (`name`, `description`, `visibility: "private" | "link" | "public"`, `coverPhotoId?`), `PATCH`/`DELETE /v1/lists/:id`, `PUT`/`DELETE /v1/lists/:id/items/:trailSlug`, `GET /v1/lists/:id` (owner, or anyone for `public`, or anyone with the link token for `link`). Favourites created on first sign-in (`system = 'favourites'`, can't be deleted).
- [ ] Tests: private list 404s for others; link list readable with token, not without; adding twice is a no-op; Favourites can't be deleted. PASS; commit.

### Task 8.2: Save button, Saved tab, list page
**Files:** `apps/web/components/save-button.tsx` (tiny island; sheet lazy), `apps/web/app/(app)/saved/page.tsx`, `apps/web/app/(app)/lists/[id]/page.tsx`, e2e `lists.spec.ts`.
- [ ] e2e: signed out → Save opens sign-in; signed in → save to Favourites from a card and from the trail page, create a list, see both in Saved; offline save shows "Will send when online" and appears after reconnect; Saved shows Last viewed. axe clean. Measure JS. Open PR 8.

---

## PR 9 — Condition and water reports (branch `m3/9-conditions`) — fresh reviewer (safety)

### Task 9.1: Report types and expiry (core)
**Files:** `packages/core/src/community-conditions.ts`, test. **Produces:** `CONDITION_TYPES` with expiry days: muddy 3, flooded 3, snow 5, fallen_tree 14, overgrown 30, washed_out 30, wildlife_hazard 3, markings_missing 60, closed `null` (until cleared); `WATER_TYPES` (tank_empty, creek_dry, water_flowing, tank_full) all 7; `expiresAt(type, createdAt): Date | null`; `orderConditions(official, community)` → official first, always.

### Task 9.2: API
**Files:** `apps/api/src/routes/conditions.ts`, test. **Produces:** `POST /v1/trails/:slug/conditions` (`type`, `note ≤ 280`, `photoId?`, `point?`, `waterPoiId?` required for water types), `GET /v1/trails/:slug/conditions` (live and not expired only, filtered by `(expiresAt IS NULL OR expiresAt > now())` in SQL, so a "closed" report with no expiry stays until cleared), `POST /v1/conditions/:id/confirm`, `POST /v1/conditions/:id/clear` (Trusted+, or the author).
- [ ] Tests: a 4-day-old mud report is not returned even if not swept; `closed` stays until cleared; a New user's report returns `unconfirmed: true`; water type without `waterPoiId` → 400; confirm by the author doesn't count. PASS; commit.

### Task 9.3: UI
- [ ] Trail page conditions block: community reports below official alerts with source ("Reported by a hiker", time, "unconfirmed" badge), "Still there?" buttons; report sheet (quick taps); water points on the map show the latest water report, plus the text list. e2e incl. "official alert is above a community closed report" and axe. Measure JS. Open PR 9.

---

## PR 10 — Report a problem, suggest an edit, community descriptions (branch `m3/10-edits`)

### Task 10.1: API
**Files:** `apps/api/src/routes/edits.ts`, `apps/api/src/routes/reports.ts`, tests. **Produces:** `POST /v1/trails/:slug/suggestions` (`field: "name" | "difficulty" | "description" | "closure" | "facilities"`, `value`, `reason`), `POST /v1/reports` (`targetType: "trail" | "review" | "photo" | "condition" | "description" | "user"`, `targetId`, `reason: "wrong_info" | "closed" | "hazard" | "duplicate" | "spam" | "abuse" | "privacy" | "other"`, `note`). Trusted description/tag edits go live with `reviewWindowEndsAt = +48h`; others `pending`. Applying an edit writes `trailVersions`.
- [ ] Tests: 3 reports from 3 users hide a review or photo (`moderationState = 'hidden'`), 3 from one user don't; 3 reports on a closure, hazard or water report leave it visible with `disputed: true`; an applied description replaces the generated one in `GET /v1/trails/:slug`. PASS; commit.

### Task 10.2: UI
- [ ] "Suggest an edit" and "Report a problem" sheets on the trail page; a "Report" item on each review, photo and report; the description label switches from "Generated from map data" to "Written by the community · CC BY-SA". e2e + axe. Open PR 10.

---

## PR 11 — Moderation, trust and appeals (branch `m3/11-moderation`) — fresh reviewer

### Task 11.1: Moderation API
**Files:** `apps/api/src/routes/moderation.ts`, `apps/api/src/routes/appeals.ts`, tests. **Produces:** `GET /v1/moderation/queue?tab=held|reported|edits|appeals` (Steward+), `POST /v1/moderation/:targetType/:id` (`action: "approve" | "remove" | "restore"`, `reason`), `POST /v1/users/:id/ban` (staff), `POST /v1/users/:id/role` (staff: steward), `POST /v1/appeals` (author, once per item), `POST /v1/appeals/:id/decide`. Every action inserts `moderationActions`; approvals add `reputationEvents` (+1 approved contribution) and an upheld report on the author adds a negative event.
- [ ] Tests: a Member gets 403 on the queue; removing writes a log row with moderator and reason; an appeal decided by the same moderator who removed it is refused when another moderator exists; approving the 3rd contribution of a 7-day-old verified user lifts them to Member at once. PASS; commit.

### Task 11.2: Screens
- [ ] `/moderation` (queue tabs, item with reasons, actions, decision log) and "Your contributions" on You (status, reason, Appeal). e2e: staff removes a review, the author appeals, a second staff restores it; axe. Open PR 11.

---

## PR 12 — AI review summary and nightly sweeps (branch `m3/12-jobs`)

### Task 12.1: Worker roles
**Files:** `apps/worker/src/summaries.ts`, `apps/worker/src/sweeps.ts`, modify `apps/worker/src/main.ts` (roles `summaries`, `sweeps`), tests. **Produces:** `summarise(trail, reviews): Promise<{ text; citations: string[] } | undefined>` — skips under 10 approved reviews or no new reviews since `summaryUpdatedAt`; rejects output whose citation numbers don't map to the given review ids; charges `aiUsage` and stops at the cap. `sweep(db)`: hides expired reports, recomputes trust levels, deletes idempotency keys older than 7 days, hard-deletes accounts 30 days after deletion.
- [ ] Tests (Anthropic mocked): 9 reviews → no call; invalid citation → not saved; cap reached → no call. PASS. Trail page shows the summary with linked citations and "Summary written by AI from N reviews". Open PR 12. Ask the user to add two Railway cron services from the worker image (`WORKER_ROLES=summaries`, weekly; `WORKER_ROLES=sweeps`, nightly) and `ANTHROPIC_API_KEY` with a spend limit.

---

## PR 13 — Profile, export, deletion, alerts check, close-out (branch `m3/13-closeout`)

### Task 13.1: Public profile, export and deletion
**Files:** `apps/web/app/(app)/u/[handle]/page.tsx`, `apps/api/src/routes/me.ts`, tests. **Produces:** `GET /v1/users/:handle` (public reviews and lists only), `PATCH /v1/me` (name, handle, bio, photo, home area), `GET /v1/me/export` (JSON of everything the user made + links to their original photos), `DELETE /v1/me` (soft delete now; reviews and photos hidden at once; hard delete by sweep after 30 days).
- [ ] Tests: private lists never appear on the profile; export contains every review, list, report and photo of the user and nothing of anyone else; after delete the session is gone and the profile 404s. e2e + axe.

### Task 13.2: Alerts on trails within 30 minutes
- [ ] e2e: replace the alerts fixture with a new alert matched to a known trail; after `revalidate` the trail page shows it with source and time. Check the live Railway conditions cron is running (Railway MCP, read-only) and record a live alert's first-seen time.

### Task 13.3: Close-out
- [ ] Lighthouse and first-load JS for home, Explore, trail (update `docs/perf/`); tick each M3 check in `docs/SPEC.md` with date and evidence, or leave it unticked with the honest reason (phone sign-in tests and the 30-second phone review need the user); tick the feature-inventory items done. Open PR 13; after merge, check trailaroo.com live (sign-in, review, save, report) and main CI green.
