# M5 part 1: download a trail

29 December 2026. Status: approved by Mohammad, 29 December 2026.

M5 (docs/SPEC.md > M5 Offline and install) is split into three designs, built in this order. This document covers the first only.

1. **Download a trail and manage downloads** (this document)
2. Download a map area of any shape, and search it offline
3. Phone notifications

## Why

Signal dies on the trail. Today a visited trail page reopens without signal, but its map doesn't, and the kept page can be dropped after 24 hours, so a trail opened on Friday night can be gone by Sunday. Hikers of other apps describe finding out at the trailhead that a map was never downloaded, or has disappeared.

**Success:** someone saves a trail at home, turns on flight mode, and opens, follows and records it on an iPhone and an Android phone. They never have to remember a separate download step.

**Failure, even if it technically works:** the app says "Works offline" and it doesn't.

## Decided with Mohammad

- Saving a trail downloads it. So does "Start this trail" with signal. This can be turned off.
- A clear "Works offline" mark shows when it's ready.
- The phone fetches the map pieces it needs from the map files we already host (approach 1 below).

Everything else here is the author's proposal. A separate reviewer read it on 29 December 2026; its three questions (removed and renamed trails, starting a trail in Safari, and where trails not on this phone appear) are answered below, also as proposals.

## Goals

- A download holds all that's needed to open, follow and record the trail with no signal.
- "Works offline" is shown only after every required piece is stored and checked.
- People can see what's stored and its size, update it and delete it.
- No new service and no new running cost.

## Not in this part

Map areas, offline search over them, notifications, background downloading while the app is closed (iPhone doesn't allow it), street-level routing, and community review photos.

## Approaches

| | Good | Less good |
|---|---|---|
| **1. The phone picks its map pieces (chosen)** | Nothing new to run. Nearby trails share pieces. The same method covers map areas later | About 75 to 370 small requests per trail, so it must resume after a dropped signal |
| 2. One prepared file per trail, built nightly | Simplest download | Nearby trails store the same map twice; a nightly job to look after; can't do drawn areas |
| 3. The region cut into fixed squares | Few files, shared | Downloads more than needed; areas can't be any shape; still a nightly job |

Mohammad picked 1 on 29 December 2026.

**Measured on the live map files, 29 December 2026, within 5 km of the route:**

| Trail | Map requests | Time on a Mac on home internet |
|---|---|---|
| Green Bottle, 1.6 km | 112 | 3.1 s |
| Cockatoo Walk, 9.5 km | 83 | 1.8 s |
| Yuraygir Coastal Walk, 65 km | 382 | 5.0 s |

Map and terrain came to about 1.4 to 6 MB for the trails measured. Not measured on a phone.

## What a download holds

| Piece | Required for "Works offline" | Detail |
|---|---|---|
| Map | Yes | Every basemap tile, zoom 0 to 14, touching the area within 5 km of the route |
| Terrain | Yes | The same for terrain, zoom 0 to 11 |
| Map lettering and icons | Yes | `public/map` (1.2 MB), once per phone, shared by all downloads |
| Trail | Yes | The trail as `/v1/trails/<slug>` serves it, so the record screen can follow it |
| Trail page | Yes | The page, plus the exact app files that page uses (see below) |
| Photos | No | The trail's own photos, at the size the page shows. None exist yet |
| Weather and alerts | No | Fetched through the existing routes, so the existing copies are fresh |

- **Zoom correction.** SPEC says zooms 10 to 16. Our files stop at 14 (map) and 11 (terrain); the map enlarges the last level beyond that, exactly as it does online. Zooms 0 to 9 are included so zooming out still shows a map. SPEC is corrected in this work.
- **A tile that doesn't exist in the source file** (open sea, for example) counts as stored: it's recorded as empty.
- **Missing optional pieces** never block "Works offline".
- **Weather and alerts keep their current rules:** always with source and time, and never shown past their expiry. A download doesn't extend how long either can be shown.

### The trail page needs its own app files

A saved page only runs with the script and style files from the release it was built in. Each release replaces the app's offline files, so a page saved before a release would open broken after it. A download therefore keeps the page together with every app file it can load, including those loaded later (map, weather, safety, sheets). Files are shared between downloads and removed when none uses them. All the app's files are about 3 MB today.

If working out a page's later-loaded files proves unreliable, keep every app file from that release. That's the simple fallback, and it costs about 3 MB per release still in use.

## How it behaves

### Starting

- **Save:** adding a trail to any list starts the download if it isn't already on this phone. The Save sheet shows progress: "Downloading, 40%", then "Works offline, 3.1 MB".
- **Start this trail:** the record screen opens at once and never waits. If the trail isn't on the phone and there's signal, it downloads while the screen is open.
- **Download button** on the trail page, for people who aren't signed in, have automatic downloads off, or deleted a download. No account is needed.
- **Result cards:** the heart is the download. A downloaded trail's card gets a small "Works offline" mark. There's no second download button on cards.
- **Only this phone:** a save made on another device doesn't download here, and nor do trails saved before this ships. Under Downloads, a group called "Saved, not on this phone" lists them, each with a Download button, plus Download all. It shows five, then "Show all". Names come from `/trails.geojson`, matched to `/v1/me/saved`, so the API doesn't change. The group needs signal and an account; without either it isn't shown.
- **Automatic downloads are skipped** when the setting is off or the browser reports Data Saver. The Download button still works.

The setting is "Download trails when I save or start them", on by default, kept on the phone, under Downloads. It says "Usually under 10 MB each".

### While downloading

- One download at a time on the phone, even with several tabs open. Others wait their turn.
- About six requests at once. Each piece is stored as it arrives.
- If signal drops or the app closes, it stops and keeps what it has. It carries on when the app is next open with signal, without fetching stored pieces again.
- After repeated failures with signal, it stops and shows "Download didn't finish" with Try again.
- Progress is by pieces stored, out of all required pieces. SPEC asks for the exact size before downloading; working that out would cost extra requests on every trail page, so the exact size is shown once downloaded. SPEC is updated.

### States

One set of words everywhere (trail page, Save sheet, Saved, record screen):

| State | Words |
|---|---|
| Not downloaded | Download |
| Waiting | Waiting to download |
| Downloading | Downloading, 40% |
| Stopped, no signal | Paused. Carries on when you have signal |
| Failed | Download didn't finish. Try again |
| No room | Not enough room on this phone |
| Ready | Works offline |
| Ready, newer map exists | Works offline. Newer map available: Update |
| Updating to a newer map | "Works offline" with "Updating, 40%" under it; the old map works until the new one is complete |
| Pieces missing | Needs downloading again |

Update and Update all are hidden when the browser says there's no signal: the words are then just "Works offline". An update that was under way adds "Paused. Carries on when you have signal" under it.

Progress is announced to screen readers at the start and the end only, not at each step. No state relies on colour alone.

### Checking it's really there

When the app opens, when Saved opens, and when a downloaded trail or its record screen opens, the app compares what's stored with the download's own list of pieces. If anything is missing, the mark goes and "Needs downloading again" shows. With signal, and if automatic downloads are on and the browser doesn't report Data Saver, it repairs itself.

If a phone clears everything, the list goes too. A signed-in person then sees their saved trails under "Saved, not on this phone". For someone signed out we can't tell, and Downloads is simply empty.

The record screen says before the hike starts whether the map works offline. It never stops anyone from recording.

### Using it with no signal

- **Map:** every map in the app looks for a stored tile first, then the network. This also helps on weak signal. Outside the downloaded area the map shows the coarser stored levels, or plain land where there are none.
- The "map needs a connection" message shows only if no stored tile covers the view. Its "Offline maps arrive in a later update" wording goes.
- **Trail page:** with signal, the network page as now. Without signal, or if the network doesn't answer in 5 seconds, the downloaded page. It shows "You're offline. Saved 29 December" so reviews and reports aren't mistaken for current ones.
- **Record screen:** reads the trail from the download. The existing three trails kept by "Start this trail" stay as they are, for trails without a finished download.
- **Saved:** opens with no signal and lists the downloads from the phone, even if never visited before. Lists that need the account say so.
- Reviews and reports written offline already wait and send later. That isn't changed.

### Staying up to date

- **Trail details and page:** refreshed quietly when the app opens with signal and the copy is over 24 hours old. Fetching everything first and then swapping means a failed refresh leaves the old copy working.
- **Map:** our map files are rebuilt monthly. The file's version tag (ETag, already readable by the app) shows whether a download is behind. The old map keeps working. The person chooses Update, or Update all.
- **An update keeps the old download until the new one is complete.** If there isn't room for both, it says so and changes nothing.
- If the map file changes partway through a download, the download starts its map pieces again, so two versions are never mixed within one download.
- **A trail removed from Trailaroo** keeps its download. The live page then answers "not found", so for a downloaded trail the app opens the download instead, with or without signal, with the note "No longer listed on Trailaroo. Saved 29 December". The note is added when the page is shown, because the stored page is older than the removal.
- **A renamed trail** gets a new address, because addresses are built from the name plus the trail's OSM number. A download is identified by that number, not the address. If the old address isn't found but the number is still in the trail list (`/trails.geojson`), the download moves to the new address and refreshes. It's never called "no longer listed".

### Room on the phone

- On the first download, ask the browser to protect our storage (`navigator.storage.persist()`). If it says no, carry on.
- Before downloading, stop with "Not enough room" if the browser reports less than 50 MB free. Recording a hike matters more than a map, so downloads never use the last of the space.
- If storage runs out partway, remove that download's unfinished pieces and say so.
- Never delete another download or any recording to make room.

### Removing

- Downloads has a Delete button per trail and Delete all, which asks first. Pieces shared with another download stay.
- With no signal, deleting one download that works offline asks first too, there and in the Save sheet, because it can't be downloaded again until there's signal. With signal, or for a download that doesn't work offline, one tap deletes it.
- A downloaded trail that's no longer listed can never be downloaded again, so deleting it always asks first in both places, with or without signal, as long as it works offline: "This trail is no longer listed, so you can't download it again."
- **Unsaving a trail keeps its download.** Losing a map by tapping a heart is worse than a few MB. The Save sheet says "Still on this phone" with a Delete download button.
- **Signing out keeps downloads.** They hold only public trail data, and someone may sign out on the trail. Deleting the account from this phone removes them.

### iPhone

- On an iPhone the Home Screen app and Safari keep separate storage, so a download made in Safari isn't in the installed app. Safari can also clear it after 7 days without a visit.
- So in Safari on an iPhone, saving a trail doesn't download it automatically. The Save sheet and Download button show a short guide first: "To use this offline, add Trailaroo to your Home Screen, open it there and download this trail." There's a "Download here anyway" button. It covers that one trail, including its repairs and refreshes; the next save shows the guide again.
- **"Start this trail" in Safari still downloads automatically,** with no guide. The hike is about to happen in that browser, so the download is where it's needed.
- The separate storage must be confirmed on a real iPhone before the guide's wording is final.
- On Android, downloads work in the browser. The install button is offered but nothing depends on it.

## Screens

Mock-ups change first, then the app (CLAUDE.md > Design reference).

- `trail.html`: Download button in every state above; the "saved on" note; offline map.
- `list.html` (Save sheet): progress, ready, no room, iPhone guide, "Still on this phone".
- `saved.html`: Downloads with real sizes (about 3 to 10 MB), the setting, Update all, the "Saved, not on this phone" group, empty state. "Download a map area" is hidden until part 2. "Your phone won't clear it" shows only when the browser has agreed to protect storage.
- `explore.html`: the "Works offline" mark on a card.
- `trail.html` also shows the "No longer listed" note.
- `record.html`: whether the map works offline, before starting.
- `profile.html`: Offline storage row with the real total.
- `privacy.html`: one line saying downloads stay on the phone.

## How it's built

- **Storage:** a new phone database (Dexie, `trailaroo-offline`), separate from recordings and the outbox. It holds downloads (slug, state, map version, piece list, size, dates) and tiles (keyed by file, version and position). Pages, app files, photos, lettering and icons go in their own service worker caches, which the general cache limits never touch.
- **Downloading** runs in the page, not the service worker. A Web Lock keeps it to one at a time across tabs.
- **Reading tiles:** the `pmtiles` protocol in `apps/web/components/map/basemap.ts` is wrapped, so the trail, record and Explore maps all gain it. The file's header is stored too, because the map asks for it before any tile.
- **Service worker** (`apps/web/app/sw.ts`): downloaded pages and their files are checked when the network fails; `/saved` is added to the pages kept from install.
- **No server table.** SPEC plans a `downloads` table so the server can say when a map is out of date. The version tag already tells us that, without the server learning which trails someone carries. SPEC is updated.
- First-load JavaScript stays under 200 KB: the download code loads on demand.
- The agent: nothing to connect. Downloads live only on the phone.

## Left to the builder

File names, exact table shapes, retry timing, how tiles covering the 5 km area are worked out, and how a page's app files are found (with the fallback above).

## Done when

Automated, against the production build:

1. Save a trail online, go offline, reload: page, map tiles, trail line and record screen all work.
2. The same after a new release has replaced the app's files.
3. Drop the connection partway: no "Works offline"; it resumes without fetching stored pieces again.
4. Remove one stored tile: the mark goes, and it repairs with signal.
5. Two downloads that share tiles: deleting one leaves the other complete.
6. No room: a clear message, no leftovers, and other downloads and recordings untouched.
7. The map file changes partway: one version in the finished download.
8. An update that fails leaves the old download working.
9. Expired alerts and old forecasts stay hidden offline in a downloaded trail.
10. Signed out: the Download button works, and Saved lists it offline.
11. A removed trail opens from its download with signal and without. A renamed one moves to its new address.
12. On an iPhone in Safari, saving shows the guide and doesn't download; starting the trail does download.
13. Accessibility checks pass on every new state, at phone and desktop size.

By hand, on an iPhone (installed) and an Android phone:

14. Download at home, turn on flight mode, close and reopen the app, open the trail, follow it and record. This is SPEC's M5 check.
15. Time a download on mobile data.
