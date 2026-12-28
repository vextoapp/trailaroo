# M5 part 1: download a trail — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Saving or starting a trail downloads it, and it then opens, follows and records with no signal on iPhone and Android.

**Architecture:** A page-side downloader fetches the map tiles around a trail from our existing PMTiles files into a new IndexedDB database, and keeps the trail page with the app files of its release in dedicated caches. The `pmtiles` protocol is wrapped so every map reads stored tiles first. The service worker serves the kept page when the network fails or answers 404.

**Tech Stack:** Next.js 16.4, React 19, Serwist 9.6, Dexie 4.4, pmtiles 4.5, MapLibre 5.24, Vitest + fake-indexeddb, Playwright 1.65. No new dependencies.

**Spec:** `docs/superpowers/specs/2026-12-29-m5-trail-downloads-design.md` (approved 29 December 2026). Read with `docs/SPEC.md` > M5 and the repo `CLAUDE.md`.

**Two pull requests:** Tasks 1–5 (mock-ups and engine, nothing new to see in the app except stored maps being read), then Tasks 6–11 (screens). Pushing, opening and merging each needs the maintainer's yes.

## Global Constraints

- "Works offline" is shown only after every required piece is stored and checked.
- Tiles: "Every basemap tile, zoom 0 to 14, touching the area within 5 km of the route"; "The same for terrain, zoom 0 to 11". A tile missing from the source file counts as stored and empty.
- Stop with "Not enough room" below 50 MB free. Never delete another download or any recording to make room.
- One download at a time across tabs; about six requests at once.
- Weather and alerts are never shown past their expiry. Downloads don't change `/weather/` or `/conditions/alerts.json` caching.
- Trail page: network first, downloaded page after 5 seconds, on failure, or on 404.
- No API or database change. No new service. No new external host.
- First-load JS under 200 KB. Dexie, pmtiles and the downloader load only from lazy chunks; `packages/core/test/client-imports.test.ts` must keep passing.
- Strings through i18n, TypeScript strict, no `any`, Zod (`zod/mini` in client code) on everything read back from storage or network.
- WCAG 2.2 AA. Progress is announced at the start and end only. No state relies on colour alone.
- State words, verbatim: "Download", "Waiting to download", "Downloading, {n}%", "Paused. Carries on when you have signal", "Download didn't finish. Try again", "Not enough room on this phone", "Works offline", "Works offline. Newer map available: Update", "Needs downloading again". While an update runs: "Works offline" with "Updating, {n}%" under it. Update and Update all are hidden with no signal.
- Before using a pmtiles, Serwist, Dexie or MapLibre call not already in the repo, look it up with Context7.
- Playwright uses fixed ports 3100 and 3195–3199, shared by every session on this Mac. If they're busy, wait; never stop a process you didn't start.

## Review Focus

1. **A release lands between fetching the page and copying its app files.** The two must match, or the page opens broken offline. Expected: the download retries, never pairs them. Pinned in Task 3.
2. **The phone shows bars but nothing loads.** A downloaded map must draw at once, without waiting for the network. Pinned in Task 2.
3. **A trail is deleted while it's downloading.** It stops, and nothing is left behind or written afterwards. Pinned in Task 4.
4. **A private window, or a browser that blocks storage.** Saving and recording still work, and there's no Download button that can't succeed. Pinned in Task 6.
5. **Two tabs each save a trail at the same moment.** Both finish, one after the other, with neither losing tiles. Pinned in Task 4.

## Decisions made while planning

- **App files:** the design allowed a fallback of keeping every app file from the release. This plan uses it from the start: the installed service worker already holds them all (about 3 MB), so they're copied phone-side with no download and no guessing which files load later.
- **Identity:** downloads are keyed by OSM id. A trail's slug ends in `-<osmId>`, so a rename is found by looking for that ending in `/trails.geojson`.
- **Quick index:** a small localStorage list (`ta-downloads`) mirrors each download's state, so cards and buttons can show marks without loading Dexie. The database is the truth; the index is rewritten from it.
- **Test map:** Playwright's `context.route` answers for `tiles.trailaroo.com`, including requests the service worker makes (Chromium only, which is what CI runs), from two small committed extracts.

## Files

| File | Job |
|---|---|
| `packages/core/src/tile-cover.ts` | Which tiles cover a route |
| `packages/core/src/offline-i18n.ts`, `src/messages/en-AU.offline.json` | Strings (`ot`), lazy code only |
| `apps/web/lib/downloads/db.ts` | Phone database and types |
| `apps/web/lib/downloads/stored-tiles.ts` | Reading stored tiles; the protocol wrapper |
| `apps/web/lib/downloads/page-pack.ts` | Keeping a trail page, app files and map assets |
| `apps/web/lib/downloads/downloader.ts` | Download, resume, remove |
| `apps/web/lib/downloads/upkeep.ts` | Check, repair, refresh, update, renamed and removed trails |
| `apps/web/lib/downloads/index-store.ts` | The quick index, the setting, `useDownload` (tiny, first-load safe) |
| `apps/web/lib/install.ts` | Is this an iPhone browser, not the installed app |
| `apps/web/lib/sw-trail-page.ts` | The service worker's trail page rule |
| `apps/web/components/downloads/*` | Button, note, keeper, Saved section |

---

### Task 1: Mock-ups (the maintainer approves these before Task 6)

**Files:** Modify `docs/mockups/{trail,list,saved,explore,record,profile,privacy}.html`, and `mockups.css` only if an existing class can't do it.

- [ ] **Step 1:** Load `frontend-design`. Draw what the design's "Screens" section lists, using the state words above and the mock-ups' existing state switcher (`data-set`), one switch per state. Copy fixed by the design:
  - Guide: "To use this offline, add Trailaroo to your Home Screen, open it there and download this trail." with "Download here anyway".
  - Setting: "Download trails when I save or start them", help "Usually under 10 MB each".
  - Groups and notes: "Saved, not on this phone", "Download all", "Show all", "Update all", "Still on this phone", "Delete download", "You're offline. Saved 29 December", "No longer listed on Trailaroo. Saved 29 December".
  - "Download a map area" is removed until part 2. The "won't clear it" line shows only in a "storage protected" state.
- [ ] **Step 2:** Run `node docs/mockups/check.mjs`. Expected: every check passes. Look at each state at 390 px and 1280 px, light and dark.
- [ ] **Step 3:** Commit `docs(mockups): trail downloads`. Show the maintainer screenshots. Tasks 2–5 may go ahead while they look; Task 6 waits for their yes.

### Task 2: Stored tiles, and every map reading them

**Files:** Create `packages/core/src/tile-cover.ts`, `packages/core/test/tile-cover.test.ts`, `apps/web/lib/downloads/db.ts`, `apps/web/lib/downloads/stored-tiles.ts`, `stored-tiles.test.ts`. Modify `packages/core/package.json` (export `./tile-cover`), `apps/web/components/map/basemap.ts`, `components/trail-map.tsx:322,371`, `components/record/record-map.tsx:143`, `packages/core/src/messages/en-AU.json:38`.

**Interfaces — Produces:**

```ts
// tile-cover.ts
export type Tile = [z: number, x: number, y: number];
export function tilesAround(lines: Position[][], radiusM: number, maxZoom: number): Tile[]; // zoom 0..maxZoom, no repeats
export const CORRIDOR_M = 5000;

// db.ts
export type MapFile = "basemap" | "terrain";
export const MAX_ZOOM: Record<MapFile, number>; // { basemap: 14, terrain: 11 }
export type Pack = { basemap: string; terrain: string; /* ETags */ tiles: string[]; files: string[]; trail: KeptTrail; bytes: number; at: number };
export type Pending = Pack & { html?: string };
export type Stop = "paused" | "failed" | "no-room";
export type Download = { osmId: number; slug: string; name: string; active?: Pack; pending?: Pending; stop?: Stop; broken?: boolean; unlisted?: boolean; newerMap?: boolean; addedAt: number };
export type StoredTile = { key: string; data: ArrayBuffer }; // zero length = the source has none
export type StoredHeader = { key: string; minzoom: number; maxzoom: number; bounds: [number, number, number, number] };
export const tileKey: (version: string, file: MapFile, t: Tile) => string; // `${version}|${file}|z/x/y`
export const headerKey: (version: string, file: MapFile) => string;       // `${version}|${file}`
export function openDownloads(name?: string): DownloadsDb; // Dexie "trailaroo-offline": downloads "osmId, slug", tiles "key", headers "key"

// stored-tiles.ts
export function withStored(db: DownloadsDb, network: AddProtocolAction): AddProtocolAction;
export function coversPoint(db: DownloadsDb, at: Position): Promise<boolean>; // a non-empty stored basemap tile at zoom 8 (the maps' minZoom)
```

- [ ] **Step 1: Failing tests for `tilesAround`**
  - `"includes each zoom from 0 to the maximum"`: for a one-point line at `[149.13, -35.28]`, the set of zooms equals 0..14 and zoom 0 is exactly `[0,0,0]`.
  - `"reaches 5 km either side"`: tiles at zoom 14 containing points 4.9 km north, south, east and west are included; one 15 km away isn't.
  - `"covers the middle of a long straight stretch"`: a two-point line 20 km long includes the zoom-14 tile at its midpoint.
  - `"never repeats a tile"`: `new Set(keys).size === tiles.length`.
- [ ] **Step 2:** `pnpm --filter @trailaroo/core test tile-cover`. Expected: FAIL, module not found.
- [ ] **Step 3:** Implement. Add points so none are more than 1 km apart, then take the tiles touching a `radiusM` box around each point (`dLat = radiusM / 111_195`, `dLon = dLat / cos(lat)`), per zoom. Run again. Expected: PASS.
- [ ] **Step 4: Failing tests for stored tiles** (fake-indexeddb, a stub `network`)
  - `"a stored tile is returned without calling the network"`; `network` not called, data equal.
  - `"answers from the phone while the network never replies"` (Review Focus 2): `network` returns a promise that never settles; the stored tile and the stored TileJSON both resolve.
  - `"TileJSON comes from the stored header"`: `{ minzoom: 0, maxzoom: 14, bounds }` with `tiles: [url + "/{z}/{x}/{y}"]`, the shape `Protocol` returns.
  - `"a stored empty tile is empty, not an error"`: basemap gives `new Uint8Array()`, terrain gives `null`.
  - `"prefers the newest map version when two hold the tile"` (order by the packs' `at`).
  - `"a tile not stored goes to the network"`, and `"a storage error goes to the network"`.
  - `"coversPoint is true inside a download's area and false elsewhere"`.
- [ ] **Step 5:** Run `pnpm --filter @trailaroo/web test stored-tiles`. Expected: FAIL. Implement both files. Expected: PASS. Versions in use are held in memory and re-read when the downloads table changes (Dexie `liveQuery`).
- [ ] **Step 6:** In `ensureProtocol`, register `withStored(openDownloads(), protocol.tile)`. In both maps, replace the plain `navigator.onLine` checks: when offline, show the offline message only if `coversPoint(centre)` is false. `map.offline` becomes "The map needs a connection. Download the trail to use its map offline."
- [ ] **Step 7:** `pnpm lint && pnpm typecheck && pnpm test`. Expected: all pass. Commit `feat(web): maps read tiles stored on the phone first`.

### Task 3: Keeping a trail page that still works after a release

**Files:** Create `apps/web/lib/downloads/page-pack.ts` + test, `apps/web/lib/sw-trail-page.ts` + test. Modify `apps/web/app/sw.ts`, `apps/web/app/serwist/[path]/route.ts` (precache `/saved`).

**Interfaces — Produces:**

```ts
// page-pack.ts
export const PAGES = "offline-pages-v1", APP_FILES = "offline-app-v1", MAP_ASSETS = "offline-map-v1";
export class ReleaseMismatch extends Error {}
export class NotListed extends Error {}
export function fetchPage(slug: string, signal: AbortSignal): Promise<string>;                 // 404 throws NotListed
export function keepAppFiles(html: string): Promise<{ urls: string[]; bytes: number }>;        // throws ReleaseMismatch
export function keepMapAssets(): Promise<{ urls: string[]; bytes: number }>;                   // /map fonts and sprites, once
export function keepPhotos(urls: string[]): Promise<{ urls: string[]; bytes: number }>;         // into MAP_ASSETS, fetched with CORS; failures are skipped
export function putPage(slug: string, html: string, savedAt: number): Promise<void>;           // key /trails/<slug>, header X-Saved-At
export function dropFiles(unused: { slugs: string[]; urls: string[] }): Promise<void>;

// sw-trail-page.ts
export function trailPage(o: { request: Request; network: () => Promise<Response>; kept: () => Promise<Response | undefined>; timeoutMs?: number }): Promise<Response>;
export function markKept(kept: Response, unlisted: boolean): Promise<Response>; // adds data-saved-at="<ms>" and, if so, data-unlisted to <html>
```

- [ ] **Step 1: Failing tests for `page-pack`** (an in-memory `CacheStorage` stand-in)
  - `"copies every app file of the installed release"`: a precache with 3 `/_next/static/` files and `/explore` gives those 3 URLs and not `/explore`.
  - `"refuses a page from another release"` (Review Focus 1): the HTML names a `/_next/static/chunks/*.js` not in the precache; throws `ReleaseMismatch` and writes nothing.
  - `"also keeps the fonts the page names"`: a `/_next/static/media/*.woff2` in the HTML is fetched and kept, since the precache holds only scripts and styles.
  - `"dropFiles leaves files another download uses"`.
- [ ] **Step 2:** Run, expected FAIL; implement; expected PASS. The precache is the one cache whose name contains `-precache-`. `fetchPage` sends `X-Offline-Download: 1` so `sw.ts` can pass it straight to the network, never to a cache.
- [ ] **Step 3: Failing tests for `trailPage`**
  - Network 200 is returned as is. A network error, or no answer in 5000 ms (fake timers), returns the kept page marked with `data-saved-at`.
  - A 404 with a kept page returns it with status 200 and `data-unlisted`. A 404 with none is returned as is.
  - A 500 with a kept page returns the kept page.
  - No network and nothing kept: throws, so the existing visited-page cache and `/~offline` still apply.
  - For a request with header `RSC: 1` and a kept page, a network failure or 404 gives `Response.error()`, so Next.js falls back to loading the page itself.
- [ ] **Step 4:** Implement; add two routes to `sw.ts` ahead of `defaultCache`: `/trails/<slug>` navigations and RSC requests (handler `trailPage`, using the preload response when there is one, then the current `defaultCache` behaviour if it throws), and `/_next/static/` (kept file first, else network). `/map/` files and photos on the tiles host read `MAP_ASSETS` first, then the network.
- [ ] **Step 5:** `pnpm test && pnpm build && pnpm --filter @trailaroo/web e2e offline.spec.ts`. Expected: PASS, including the existing "visited trail page reopens in flight mode". Commit `feat(web): a kept trail page keeps its own app files`.

### Task 4: The downloader

**Files:** Create `apps/web/lib/downloads/index-store.ts`, `downloader.ts`, and tests for both.

**Interfaces — Consumes:** Tasks 2 and 3. **Produces:**

```ts
// index-store.ts (first-load safe: no Dexie, no pmtiles)
export type DownloadState = "waiting" | "downloading" | "paused" | "failed" | "no-room" | "ready" | "newer-map" | "broken";
export type Entry = { osmId: number; slug: string; state: DownloadState; unlisted?: boolean; bytes?: number };
export function entries(): Entry[];
export function publish(all: Entry[], progress?: { osmId: number; percent: number }): void; // localStorage "ta-downloads" + event; storage events reach other tabs
export function useDownload(slug: string): (Entry & { percent?: number }) | undefined;
export function autoOn(): boolean; export function setAutoOn(on: boolean): void; // "ta-downloads-auto", default true
export function canDownload(): boolean; // service worker, indexedDB, caches and navigator.locks all present and localStorage writable
export function mayAutoDownload(why: "save" | "start"): boolean; // canDownload, setting on, no Data Saver, and not (save in an iPhone browser)

// downloader.ts
export const downloads: {
  add(slug: string): Promise<void>;          // starts or resumes; resolves when it stops for any reason
  resume(): Promise<void>;                   // every download with something pending
  remove(osmId: number): Promise<void>; removeAll(): Promise<void>;
  run(d: Download, o: { map: boolean }): Promise<void>; // builds `pending`, then swaps it in; used by upkeep. map false = keep the current map version
};
export function createDownloads(deps?: Partial<Deps>): typeof downloads; // Deps: db, tile source, page-pack, storage estimate, locks, now
```

Also create `apps/web/lib/install.ts`: `isIosBrowser(): boolean` (iPhone, iPad or iPod, or a Mac with more than one touch point; not `navigator.standalone`; not display-mode standalone).

- [ ] **Step 1: Failing tests** (fake-indexeddb, fake tile source with ETags and a request log)
  - `"stores every required piece, then says ready"`: before the last piece the state is `downloading`, never `ready`; after, `active.tiles` equals `tilesAround` for both files and `pending` is undefined.
  - `"a dropped connection pauses, and resuming fetches only what's missing"`: fail after 20 tiles; state `paused`; resume; the first 20 keys aren't requested again.
  - `"three failures in a row with signal is failed, not paused"`.
  - `"the map file changes partway"`: the ETag changes after 10 tiles; every tile key in the finished pack has the new version, and none of the old version's keys remain.
  - `"no room before starting"`: `quota - usage` of 49 MB gives `no-room` with no request made. 51 MB starts.
  - `"room runs out partway"`: a `QuotaExceededError` gives `no-room`, that download's unfinished pieces are gone, another download's tiles are intact.
  - `"deleting one of two trails keeps the shared tiles"`.
  - `"deleted while downloading"` (Review Focus 3): `remove` mid-run; no rows, tiles or files remain after the run settles.
  - `"two tabs at once"` (Review Focus 5): two `createDownloads` on one database and one lock manager add different trails; at most one is downloading at any time, and both end `ready`.
  - `"a failed update keeps the old copy"`: `active` is unchanged and still readable.
  - `"photos that fail don't block ready"`.
  - `mayAutoDownload`: false for `save` and true for `start` in an iPhone browser; false for both with the setting off or `saveData`.
- [ ] **Step 2:** Run, expected FAIL.
- [ ] **Step 3: Implement.** Order within a run: trail JSON (`/v1/trails/<slug>`), ETags, page, app files, map assets, tiles (six workers), photos, then one swap: `putPage`, then a single database transaction moving `pending` to `active`, then drop unused pieces. Details the tests don't settle:
  - Everything runs inside `navigator.locks.request("trailaroo-downloads", …)`; `remove` aborts the run with an `AbortController`, then takes the lock. Other tabs learn of a removal by the row being gone, checked before each write.
  - `PMTiles.getZxy` silently moves to a changed file after one retry, so after each tile compare `(await archive.getHeader()).etag` with the pack's version and restart the tiles if they differ. The version itself is read with `fetch(url, { headers: { range: "bytes=0-0" }, cache: "no-store" })`.
  - `ReleaseMismatch` calls `registration.update()` and leaves the download `paused`; it's retried on `controllerchange` and when the app next opens.
  - The first run calls `navigator.storage.persist()` and ignores the answer.
  - A run also requests `/weather/<cell>` and `/conditions/alerts.json` once, ignoring failures, so the existing caches are fresh.
- [ ] **Step 4:** Run, expected PASS. `pnpm lint && pnpm typecheck`. Commit `feat(web): download a trail to the phone`.

### Task 5: Upkeep

**Files:** Create `apps/web/lib/downloads/upkeep.ts` + test, `apps/web/components/downloads/keeper.tsx`. Modify `apps/web/app/layout.tsx`, `apps/web/components/you/delete-account-sheet.tsx`.

**Interfaces — Produces:**

```ts
export function check(osmId?: number): Promise<void>;    // missing pieces → broken; repairs when online and autoOn()
export function refresh(): Promise<void>;                // details over 24 hours old, without the map; sets newerMap
export function updateMap(osmId?: number): Promise<void>;// one, or all with newerMap
export function settleMissing(slug: string): Promise<{ movedTo: string } | "unlisted" | "unknown">;
```

- [ ] **Step 1: Failing tests**
  - `check`: one deleted tile gives `broken`; online with the setting on it becomes `ready` after fetching exactly one tile; with the setting off it stays `broken`. A missing page or app file is also `broken`.
  - `refresh`: a copy 23 hours old makes no request; 25 hours old replaces the page and trail and keeps the tiles; a new ETag sets `newerMap` and fetches no tiles; a failure changes nothing.
  - `updateMap`: afterwards all tiles are the new version and the old ones are gone. Without room for both it's `no-room`, the old copy still works.
  - `settleMissing`: a slug in `/trails.geojson` ending `-<osmId>` moves the download (`{ movedTo }`), its page is under the new address and the old one is gone; not in the list gives `"unlisted"` and sets it; the list failing to load gives `"unknown"` and changes nothing.
  - An unlisted download is never deleted by any of these.
- [ ] **Step 2:** Run, expected FAIL; implement; expected PASS.
- [ ] **Step 3:** `DownloadsKeeper` in the layout, like `RecordingKeeper`: after idle, only if `entries()` isn't empty, load the downloader and run `check`, `resume`, `refresh` in that order; run `resume` again on `online`. Deleting the account calls `removeAll()`; signing out doesn't.
- [ ] **Step 4:** `pnpm test && pnpm build`; first-load JS on `/`, `/explore` and a trail page grows by less than 3 KB gzipped against `main` (put both figures in the PR). Commit `feat(web): keep downloads checked and current`. Then run code-simplifier, /code-review and /security-review on the branch, and ask the maintainer about the first PR.

### Task 6: Trail page, and the flight-mode test (needs the approved mock-ups)

**Files:** Create `apps/web/components/downloads/download-button.tsx`, `kept-note.tsx`, `ios-guide.tsx`, `packages/core/src/offline-i18n.ts`, `packages/core/src/messages/en-AU.offline.json`, `apps/web/e2e/downloads.spec.ts`, `e2e/map-fixture.ts`, `e2e/map/basemap.pmtiles`, `e2e/map/terrain.pmtiles`. Modify `apps/web/app/(app)/trails/[slug]/page.tsx`.

**Interfaces — Produces:** `<DownloadButton slug name />`, `<KeptNote slug />`; `serveMap(context, { failAfter?, etag? }): Promise<{ requests: string[]; set(o): void }>` in `map-fixture.ts`.

- [ ] **Step 1:** Make the test map with the pmtiles CLI from `.data/tiles`: both files, region = 500 m around `FIXTURE_SLUG`'s route, full zoom range. Together under 1 MB. Everything else in the corridor is then "missing from the source", which is a case we need anyway.
- [ ] **Step 2: Failing e2e tests**
  - `"a downloaded trail opens, shows its map and can be recorded in flight mode"`: tap Download, wait for "Works offline", `context.setOffline(true)`, reload. The heading shows, "You're offline. Saved" shows, "The map needs a connection" doesn't, and the map requested no tile from the network. Then "Start this trail" shows the trail's name on the record screen and recording starts (`e2e/gps.ts`).
  - `"it still opens after a new release"`: after downloading, delete the precache and make `/_next/static/**` answer 404 through `context.route`; go offline; the page opens and its map draws.
  - `"signal lost partway"`: `failAfter: 20`; "Paused. Carries on when you have signal"; no "Works offline"; restore; it finishes with no tile requested twice.
  - `"a removed trail opens from its download"`: route the page to 404 and leave it out of `/trails.geojson`; the note reads "No longer listed on Trailaroo. Saved …".
  - `"a renamed trail moves to its new address"`: the URL becomes the new one, with no "No longer listed" at any point.
  - `"expired alerts stay hidden in a downloaded trail offline"`, using `alerts-fixture.mjs` and the page clock.
  - `"a private window has no Download button"` (Review Focus 4): with `navigator.serviceWorker` removed by an init script, the button is absent and Save still works.
  - axe on every button state.
- [ ] **Step 3:** Run `pnpm build && pnpm --filter @trailaroo/web e2e downloads.spec.ts`. Expected: FAIL, no Download button.
- [ ] **Step 4:** Implement. `DownloadButton` shows the state words; one `role="status"` line announces only the start and the end. On opening, a downloaded trail's button runs `check(osmId)`. In an iPhone browser it opens the guide sheet first for a trail with no download on this phone (`ios-guide.tsx`, made here and reused in Task 7). `KeptNote` reads `data-saved-at` and `data-unlisted` from `<html>`; when unlisted it calls `settleMissing` first, then either goes to the new address with `location.replace` or shows the note.
- [ ] **Step 5:** Run again on phone and desktop. Expected: PASS. Commit `feat(web): download button and offline trail page`.

### Task 7: Saving downloads

**Files:** Modify `components/save-sheet.tsx`, `app/(app)/explore-view.tsx` (the card, beside its heart), `lib/install.ts`. Test: `e2e/downloads.spec.ts`.

- [ ] **Step 1: Failing e2e tests**
  - `"saving a trail downloads it"`: the sheet goes from "Downloading, {n}%" to "Works offline, {size}".
  - `"with the setting off, saving doesn't download"`.
  - `"in Safari on an iPhone, saving shows the guide"`: iPhone user agent; the guide's text, no tile requests; "Download here anyway" downloads that trail; saving a second trail shows the guide again.
  - `"unsaving keeps the download"`: "Still on this phone", and "Delete download" removes it.
  - `"a downloaded trail's card says Works offline"` on Explore.
  - `"on Android in the browser, an Install button is offered once a trail is downloaded"`: dispatch a stub `beforeinstallprompt`; tapping calls its `prompt()`; without the event there's no button, and downloading works either way.
- [ ] **Step 2:** Run, expected FAIL. Implement: `lib/install.ts` gains `onInstallable(fn: (prompt: () => Promise<void>) => void): () => void`, holding the event from the keeper's load. In the sheet, each place that calls `setSaved(slug, true)` also calls `downloads.add(slug)` if `mayAutoDownload("save")` and it isn't downloaded. Expected: PASS. Commit `feat(web): saving a trail downloads it`.

### Task 8: Starting downloads, and the record screen

**Files:** Modify `apps/web/lib/recorder/follow-trail.ts`, `components/record/record-screen.tsx`, `ready-panel.tsx`, `packages/core/src/messages/en-AU.record.json`. Tests: `follow-trail.test.ts`, `e2e/downloads.spec.ts`.

- [ ] **Step 1: Failing tests**
  - Unit: `loadFollowTrail` uses the kept trail, then the downloaded one, then the network.
  - e2e `"starting a trail downloads it without holding up the hike"`: with tiles delayed 5 s, Start recording is enabled within 1 s; the panel goes from "Downloading, …%" to "Map works offline".
  - e2e `"starting in Safari on an iPhone downloads with no guide"`.
  - e2e `"no signal and no download"`: the panel says "The map won't work without signal" and recording still starts.
- [ ] **Step 2:** Run, expected FAIL; implement (opening `/record?trail=` calls `downloads.add` if `mayAutoDownload("start")`, otherwise `check`); expected PASS, along with the existing `record`, `navigate` and `gps` specs. Commit `feat(web): the record screen says whether the map works offline`.

### Task 9: Downloads in Saved

**Files:** Create `apps/web/components/downloads/downloads-section.tsx`, `not-on-phone.tsx`. Modify `app/(app)/saved/saved-view.tsx`, the You page's storage row (as `profile.html` shows). Tests: `e2e/downloads.spec.ts`.

- [ ] **Step 1: Failing e2e tests**
  - `"Saved opens in flight mode, signed out and never visited"`: the download is listed with its size; lists say they need signal.
  - `"delete, and delete all, which asks first"`.
  - `"Update brings the newer map"`: change the ETag; "Works offline. Newer map available: Update"; after it, "Works offline". "Update all" shows with two or more.
  - `"trails saved elsewhere are offered"`: a signed-in person with 6 saved and none downloaded sees "Saved, not on this phone" with 5 rows, "Show all" gives 6, "Download all" downloads them one at a time.
  - `"storage is only called protected when the browser agreed"`: stub `navigator.storage.persisted` both ways.
  - axe with downloads, without, and offline.
- [ ] **Step 2:** Run, expected FAIL; implement; expected PASS. Opening Saved runs `check()`. Each row's size counts all its pieces; the total counts shared pieces once, and the section says so. Names come from `/trails.geojson` matched to `/v1/me/saved`. The group is absent offline and signed out. Commit `feat(web): manage downloads in Saved`.

### Task 10: Documents, and two test fixes promised earlier

**Files:** `docs/SPEC.md`, `CLAUDE.md` (only if a command changed), privacy strings in `packages/core/src/messages/en-AU.json`, `apps/web/e2e/record.spec.ts`, `e2e/weather.spec.ts`.

- [ ] **Step 1:** SPEC: corridor zooms are 0–14 for the map and 0–11 for terrain; the size is shown after downloading; there's no `downloads` table; on result cards the heart is the download; part 1 of M5 built, with the phone checks still open. Tick nothing that needs a real phone.
- [ ] **Step 2:** Privacy page: "Trails you download stay on this device. We don't keep a list of them."
- [ ] **Step 3:** The recording-count test (`record.spec.ts:147`) expects `sent + 2`, but the browser can deliver two identical first readings as one. Count what the page is given instead: an init script wraps `navigator.geolocation.watchPosition` and counts its success callbacks, and the test expects stored points to equal that count. Run it with `--repeat-each=20`. Expected: 20 of 20.
- [ ] **Step 4:** The 7-day forecast test (`weather.spec.ts:24`) fails when the run crosses midnight in Canberra, because the web server's cached forecast then starts yesterday. Expect 7 days, or 6 only when the body's fetch time falls on an earlier Canberra date than now. Expected: PASS.
- [ ] **Step 5:** Commit `docs: trail downloads` and `test: steadier recording count and forecast tests`.

### Task 11: Reviews, then real phones

- [ ] **Step 1:** Full run: `pnpm lint && pnpm typecheck && pnpm test && pnpm build && pnpm e2e && node docs/mockups/check.mjs`. Expected: all pass.
- [ ] **Step 2:** In order: code-simplifier, web-design-guidelines on the changed screens, /code-review, /security-review. Fix what's real; report what each found.
- [ ] **Step 3:** Ask the maintainer about the second PR, then post `@coderabbitai review`.
- [ ] **Step 4:** After release, the maintainer checks on an installed iPhone app and an Android phone: download at home, flight mode, close and reopen, open the trail, follow and record; and time one download on mobile data. On the iPhone, also download a trail in Safari and see whether the installed app has it. If it does, the guide's wording changes before M5 is called done.
