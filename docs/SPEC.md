# Trailaroo PWA — Product & Build Spec

Last updated: 25 Nov 2026 · Owner: Mohammad Syed

## Summary

We're building a free, open, installable web app for finding, planning, recording and sharing trails. It does everything AllTrails does, with nothing behind a paywall, and it runs on open data that the community can improve. It ships as a PWA, so it works in any phone or desktop browser, installs to the home screen and works offline on the trail.

**Name:** Trailaroo (trailaroo.com). Chosen 25 Nov 2026; see Risks and open questions > Decisions made.

**Who it's for**

- Hikers, walkers, runners and riders who want trail info, maps and navigation without a subscription.
- Locals who know their trails and want to keep the info accurate: conditions, closures, photos, reviews.
- Clubs, councils and park groups who want to publish and maintain routes in the open.

**Principles**

1. **Everything free, from day one.** Offline maps, navigation, wrong-turn alerts, conditions, weather, heatmaps, custom routes and 3D previews are all included. There is no Plus or Peak tier.
2. **Open data in, open data out.** Trails and maps come from OpenStreetMap and other open sources. Fixes to trail geometry go back to OpenStreetMap, community content is openly licensed, and data can be exported.
3. **Offline first.** The trail is where signal dies. Anything needed on the trail works with no connection, and anything recorded offline syncs later.
4. **Safety over engagement.** Accurate conditions, closures and turnaround guidance matter more than streaks and badges. Dark patterns are banned.
5. **Privacy by default.** Home and start locations are hidden, recordings are private until shared, there are no ad trackers and location data is never sold.
6. **Global from the start, local in feel.** It works anywhere OpenStreetMap has trails. Australia, starting with the ACT and NSW, is the first region to curate well.

**What 'stellar' means, in measurable terms**

| Bar | Target |
| --- | --- |
| First load on a mid-range phone over 4G | Interactive in under 2.5 s; Lighthouse PWA, Performance and Accessibility scores of 95 or more |
| Trail page | Every stat AllTrails shows, plus data sources and the date each was last checked |
| Offline | A downloaded trail opens and navigates with flight mode on |
| Recording | A 3-hour hike records with no gaps when the screen stays on (see PWA platform realities) |
| Accessibility | WCAG 2.2 AA, fully usable with a screen reader and a keyboard |
| Community | A new user can post a review, photo or condition report in under 30 seconds |
| Openness | AGPL code, ODbL data, an open API and full data export |

## Reference app audit

The AllTrails screenshots show five tabs and one deep trail page. We match every element and fix the weak spots listed in the last column.

| Screen | What AllTrails shows | Our improvement |
| --- | --- | --- |
| Explore | Search box ("Find trails", switching to "Find cities"); filter chips for Difficulty, Length, Elevation gain, Activity and Features; Last viewed; result count (479 trails); sort by Most relevant; big photo cards with a mini route map, heart and download; floating Map button | Search across trails, places, peaks and parks in one box; filters for distance from you, route type, dog rules, shade, surface, accessibility and closures; list and map in sync on desktop |
| Trail page: header | Photo carousel, mini map, name, rating (4.6 from 1,498 reviews), difficulty, park; length, elevation gain, estimated time, route type | Show how the difficulty and time were worked out, with a personal time estimate based on your past pace |
| Trail page: body | Description with "more"; route map with photo pins; Preview flyover and Photo tour; Customise route; Driving directions | Elevation profile you can scrub along the route; trailhead parking, toilets and water from OpenStreetMap; public transport directions as well as driving |
| Top sights | Viewpoint, monument, peak and "+1 more" | Points of interest from OpenStreetMap and Wikidata, each with a photo and a short note |
| Tags | Dogs on lead, Child-friendly, Bird watching, Hiking, Running, Walking, Forests, Historic sites, Views, Wildlife | Tags built from OpenStreetMap data plus community votes, each showing how confident we are |
| Popular times | Busyness by hour and day, locked to Plus; community heatmap | Free. Built from consenting users' anonymised recordings, with no data shown until enough people contribute |
| Weather | 7-day forecast, high and low, rain chance, sunrise and sunset | Adds hourly forecast, wind, UV, fire danger, official warnings, and a daylight-left warning before you start |
| Trail conditions | Wet terrain (13.2 mm of rain in the last 72 hours), breeze, UV index, weather map; locked to Plus | Free. Adds community condition reports (mud, snow, closure, hazard) that expire after a set time, plus official park alerts |
| Surface type | Bar showing paved 93%, steps 3%, unknown 2%, wood 1% | Same, plus surface and steepness coloured along the route on the map |
| Reviews | Rating and count; AI summary; Review trail; Suggest trail update; reviews with stars, tags, conditions, parking, difficulty, likes and "Show activity" | Review summary that cites the reviews it draws on; review search and filters; a "Suggest update" form that becomes an OpenStreetMap edit or a moderated change |
| Saved | Last viewed, Custom routes, Favourites, plus "+" for new lists | Lists that can be shared, collaborative or public; collections made by clubs and parks |
| Navigate | Live map with recorded track, timer (29:03:05) and distance (45.64 km); Paused; Build custom route; layers; Keep screen on | Wrong-turn alerts, a breadcrumb back to the start, battery saver, and a gap-free recording strategy (see PWA platform realities) |
| Activity | You, Community and Following tabs; yearly stats; park stamps; monthly streak; "Build your trail journal" | Yearly stats, personal records and calendar heatmap; stamps based on real places, starting with Australian parks |
| For you | Explore your local area (Mountain views, Lakes, Rivers); based on your activity; Keep exploring; activities; Keep it local; Weekend-worthy; Find your next favourite; bucket list; Top picks worldwide | Same sections, built from open data and community lists, with a clear note on why each was recommended |
| Profile and settings | Plus badge; followers and following; Logbook (Peak); settings for phone, subscription, Facebook, contacts, devices, privacy, email, push, language, advanced, support | No tiers. Adds data export, account deletion, units, map style, offline storage manager and connections to devices and other apps |

**Weak spots in AllTrails we'll avoid**

- Key safety info (conditions, popular times, offline maps, wrong-turn alerts) is paywalled. All of it is free here.
- Profile location (Sydney) doesn't match where the app recommends trails (Canberra). We use a clear home area plus your current location, both editable.
- Persistent upsell prompts ("Unlock more features", "Try Navigator"). Here, prompts are only for useful actions.
- Reference content is US-centric ("Best of U.S. national parks", Arches and Yosemite park stamps for an Australian user). Content follows the user's region.

## Activities

We support every activity AllTrails offers, from launch. AllTrails' filter lists 20: hiking, walking, trail running, running, mountain biking, road biking, off-road driving, scenic driving, backpacking, camping, bike touring, snowshoeing, cross-country skiing, skiing, paddle sports, fishing, horse riding, bird watching, rock climbing and via ferrata ([AllTrails help](https://support.alltrails.com/hc/en-gb/articles/37227964040852-How-to-use-filters-to-find-trails)). They group into six families. Each family shares a difficulty scale, a routing profile and recording settings, so we build six sets of rules, not twenty.

| Family | Activities | Difficulty from | Routing profile | Recording and stats | Main OSM data |
| --- | --- | --- | --- | --- | --- |
| On foot | Hiking, walking, running, trail running, backpacking, bird watching | `sac_scale`, `trail_visibility`, grade, length | BRouter hiking | Pace (min/km); auto-pause under 1 km/h | `route=hiking`, `route=foot`, `highway=path/footway/track` |
| Technical on foot | Rock climbing, via ferrata | `climbing:grade:*`, `via_ferrata_scale` | Hiking profile to the start of the climb only | Approach track plus time at the crag | `climbing=crag/route`, `highway=via_ferrata` |
| Bike | Mountain biking, road biking, bike touring | `mtb:scale`, `mtb:scale:imba`, surface, grade | BRouter MTB, road and gravel | Speed (km/h); auto-pause under 3 km/h; higher GPS rate | `route=mtb`, `route=bicycle`, `highway=cycleway`, `mtb:*` tags |
| Vehicle | Off-road driving, scenic driving | `4wd_only`, `tracktype`, `smoothness`, seasonal closures | BRouter car profile with track rules | Speed; drive time; longer GPS interval | `highway=track`, `4wd_only=yes`, `scenic=yes`, `seasonal=*` |
| Snow | Skiing, cross-country skiing, snowshoeing | `piste:difficulty`, `piste:grooming` | Piste-aware hiking profile | Speed and descent; snowshoe uses pace | `piste:type=*`, `route=piste` |
| Water and camp | Paddle sports, fishing, camping | `whitewater:section_grade`, access and distance | Water routes drawn by hand; foot profile for access | Paddle speed; camping logs nights | `route=canoe`, `waterway=*`, `leisure=fishing`, `tourism=camp_site` |

**Rules for the build**

- A trail can carry several activities, each with its own difficulty and estimated time ("Moderate hike, Easy MTB").
- Every activity family has its own icon, colour-blind-safe colour, filter chip and recording preset.
- Where a permit, licence, booking or seasonal closure applies (fishing licences, park camping bookings, alpine ski seasons, 4WD seasonal closures), the trail page shows a clear reminder with a link to the official source.
- Data depth varies: OSM is rich for hiking, walking, running and cycling in the ACT and NSW. Snow, paddling and climbing will start thinner, so community contributions and steward review matter most there.

## Feature inventory

Every feature below ships in v1 and is free. The build order (later section) sequences the work but cuts nothing. Each item is written so Claude Code can turn it into a ticket.

### 0. First visit (added 25 Nov 2026)

- [x] A home screen for new visitors that says in one look what the app is (free for good, works with no signal, made in the open), how it works in three steps, and offers one clear first step ("Find a trail near you")
- [x] Never blocks a shared trail link: someone opening a trail page sees the trail first, with a light "new here?" strip
- [ ] Returning visitors land on Explore; the home screen stays one tap away under About (done for the installed app via start_url; the website still opens on the home page)

### 1. Explore

- [ ] Unified search: trails, places, parks, peaks and points of interest, with typo tolerance and results ranked by distance and rating (M2, 29 Nov 2026: done except ranking by rating, which needs M3 ratings)
- [ ] Filters: difficulty, length, elevation gain, estimated time, route type (loop, out-and-back, point-to-point), activity, features (views, waterfall, lake, river, beach, forest, wildflowers, wildlife, historic, cave), dog policy, kid-friendly, wheelchair-friendly, surface, shade, distance from me, rating, open or closed (M2, 29 Nov 2026: done except rating (M3) and shade (M7); open or closed done in M2 plan 5, 30 Nov 2026)
- [ ] Sort: most relevant, closest, highest rated, most reviewed, newest, shortest, longest (M2, 29 Nov 2026: done except highest rated and most reviewed, which are M3)
- [ ] Result cards: photo carousel, mini route map, rating, difficulty, length, estimated time, save and download (M2, 30 Nov 2026: the photo carousel is done, built but untested on real photos because none have been picked yet; rating and save are M3. There's no download button on cards: the heart is the download, and a downloaded trail's card says "Works offline" (M5 part 1, 31 Dec 2026))
- [x] Map view: clustered trail pins, route lines on zoom, "search this area", synced with the list (side by side on desktop) (done 29 Nov 2026)
- [x] Last viewed and recent searches (done 29 Nov 2026, kept on the device only)
- [x] Location: device GPS, a chosen home area or a typed place, editable at any time (done 29 Nov 2026, kept on the device only, never in a link)

### 2. Trail page

- [ ] Header: photos, name, park, rating, difficulty, length, elevation gain, estimated time, route type (M2: done except rating, M3)
- [ ] Personal time estimate based on your past pace
- [x] Description (written by the community or generated from data and labelled as such), with how to get there
- [x] Interactive map: route, start point, direction arrows, photo pins, points of interest, water, toilets, parking, shelters
- [x] Elevation profile that highlights the matching point on the map as you scrub, with steepness colouring and max grade
- [x] Surface breakdown, with surface colouring along the map line
- [x] Top sights from OpenStreetMap and Wikidata
- [x] Tags with confidence and source
- [x] 3D flyover preview (terrain) and photo tour (M2 plan 6, 1 Dec 2026; the photo tour is built but can't be seen until a trail has 2+ picked photos)
- [ ] Popular times by hour and day, and a community heatmap
- [x] Weather: 7-day and hourly forecast, sunrise and sunset, UV, wind, rain in the last 72 hours, fire danger, official warnings (M2: forecast done in plan 4; fire danger and official warnings done in plan 5, 30 Nov 2026)
- [ ] Conditions: computed (wet terrain, heat, wind) plus community reports that expire and official park alerts and closures (M2: computed done in plan 4; official alerts and closures done in plan 5, 30 Nov 2026; community reports M3)
- [ ] Reviews: AI summary that cites its sources, search, filters, likes, the reviewer's linked recording
- [ ] Actions: download offline, save to a list, share, start navigation, customise route, directions (drive, public transport, walk), report a problem, suggest an edit, export GPX, KML or FIT (M2: share, directions, suggest an edit, GPX and KML done; start navigation done in M4 part 1, 23 Dec 2026; FIT of a trail M4 (FIT of your own recordings is done), download built in M5 part 1, 31 Dec 2026, save M3, customise M6, report M3)
- [x] Nearby and similar trails
- [x] Data sources and attribution, and the date data was last updated

### 3. Navigate and record

- [x] Live map with position, heading and accuracy circle (M4 part 1, 23 Dec 2026; the heading shows where the phone's compass is available)
- [x] Follow a trail, with progress, distance and time left, and arrival before sunset (M4 part 1, 23 Dec 2026; no progress on trails whose map is in separate pieces, see Decisions made)
- [ ] Off-route (wrong-turn) alerts by vibration, sound and notification (M4 part 1, 23 Dec 2026: sound, vibration where the phone has it, and a banner are done; notifications aren't)
- [x] Record freely without a trail: pause, resume, auto-pause (M4 part 1, 23 Dec 2026)
- [x] Live stats: time, moving time, distance, pace, elevation gain and loss, current altitude (M4 part 1, 23 Dec 2026)
- [ ] Keep screen on (Wake Lock) and a battery saver mode with dim UI and lower GPS rate (M4 part 1, 23 Dec 2026: Wake Lock, the black pocket screen and a battery saver that keeps one GPS reading in five are done; a web app can't lower the GPS rate itself)
- [x] Crash-safe recording: every point saved on the device as it comes in, so a crash or reload resumes the recording (M4 part 1, 23 Dec 2026)
- [ ] Waypoints and photos taken during the hike, pinned to the track (M4 part 1, 23 Dec 2026: waypoints are saved with the hike, but not shown on its map yet; photos aren't built)
- [x] Route back to start and a compass bearing to any point (M4 part 1, 23 Dec 2026: the way back is a straight line with its distance and bearing)
- [ ] Map layers: outdoor, satellite, topo, hillshade, contours, terrain 3D, heatmap, trail difficulty, public land, fire danger
- [ ] After the hike: summary, splits, elevation profile, edit, privacy setting, convert to a public trail or share (M4 part 1, 23 Dec 2026: summary, splits, elevation profile and edit are done, with GPX and FIT downloads; every hike is private until sharing arrives in M6)
- [ ] Live location sharing with chosen contacts, plus an overdue alert if you don't finish by a set time (see safety)

### 4. Custom routes and planning

- [ ] Route builder: tap points to snap to trails or draw freehand; undo and redo; out-and-back and loop helpers
- [ ] Stats as you build: distance, elevation and estimated time
- [ ] Import GPX, KML, FIT or TCX; export the same formats
- [ ] Multi-day trips: split a route into days with camps and water
- [ ] Waypoints and notes along the route

### 5. Offline

- [ ] Download a trail: map tiles along a buffer around the route, terrain, trail data, photos and the latest weather (M5 part 1, 31 Dec 2026: built, with browser tests; not ticked until it has been checked on a real iPhone and an Android phone)
- [ ] Download a map area of any shape
- [ ] Storage manager: size of each download, update and delete, total quota (M5 part 1, 31 Dec 2026: built, under Downloads in Saved; the phone checks are still open)
- [ ] Offline search over downloaded areas
- [ ] Reviews, condition reports and recordings made offline sync when back online

### 6. Saved and lists

- [ ] Favourites, Last viewed, Custom routes, Downloads
- [ ] Custom lists: private, shared by link, collaborative or public, with cover photo and description
- [ ] Follow public lists from clubs, parks and creators

### 7. Activity and stats

- [ ] You: stats for the year and all time, personal records, calendar heatmap, monthly streak, park stamps, peak list (like a summit register), countries and regions
- [ ] Community feed: recent activity and reviews near you
- [ ] Following feed
- [ ] Logbook: every activity, filterable, plus export (M4 part 1, 23 Dec 2026: the list is done, with GPX and FIT for each hike and all of them in the data export; filters aren't)
- [ ] Nature sightings (added 25 Nov 2026): log a plant, animal or fungus with a photo during a hike and, if you connect your iNaturalist account, send it there for identification by the iNaturalist community. No paid AI; the sighting's exact location follows your privacy zones
- [ ] Goals: distance, elevation or number of trails per month or year

### 8. For you

- [ ] Explore your local area by theme (mountain views, lakes, rivers, waterfalls)
- [ ] Based on your activity (similar trails)
- [ ] Keep exploring (recently viewed)
- [ ] Activities you prefer
- [ ] Keep it local (top trails nearby)
- [ ] Weekend-worthy (parks within 200 km)
- [ ] Regional highlights and community collections
- [ ] Bucket list (iconic trails worldwide)
- [ ] Each section says why it was recommended

### 9. Community and contribution

- [ ] Reviews with stars, tags, conditions, parking, difficulty felt, photos
- [ ] Photo uploads with location, licence choice (CC BY or CC BY-SA) and automatic removal of location metadata except on trail photos
- [ ] Condition reports: quick taps (muddy, flooded, snow, fallen tree, closed, overgrown, washed out, wildlife hazard, track markings missing) with photo and expiry
- [x] Water reports (added 25 Nov 2026): tank empty, creek dry, water flowing, tank full, pinned to the water source and expiring after 7 days; shown on the trail page and on water points on the map (10 Dec 2026: the trail map rings a point a hiker reported dry and badges one with water; the newest live report decides, checked against its expiry in the browser; tapping the point or its key line opens the report in Conditions)
- [ ] Suggest an edit: name, difficulty, description, route geometry, closures, facilities
- [ ] Contribute new trails from your recordings: guided flow to publish to OpenStreetMap, or as a community route in our database
- [ ] Follow users, like and comment, and report content
- [ ] Contributor reputation and moderation (see Community section)

### 10. Profile and settings

- [ ] Profile: photo, name, home area, bio, stats, public lists, public activities
- [ ] Sign-in: email magic link, passkeys, Google (Apple added in M8, see Decisions); no phone number required
- [ ] Privacy: profile visibility, default activity visibility, privacy zones around home, hide start and finish
- [ ] Notifications: push and email, per type
- [ ] Units (metric or imperial), language, map style, theme (light, dark, system)
- [ ] Coordinate format (decimal degrees, degrees-minutes-seconds, UTM/MGA, MGRS), used everywhere coordinates appear, including the emergency screen (added 25 Nov 2026)
- [ ] Energy estimate per activity (kilojoules by default in en-AU, calories optional), from distance, climb, time and an optional body weight kept on the device
- [ ] Connected devices and apps: import from Garmin, Strava, Apple Health and Google Health Connect by file or official API where allowed
- [ ] Data export (everything, in open formats) and account deletion
- [ ] Help, feedback and status page
- [ ] Send a log file: a support bundle (app version, sync queue, recent errors, no location history unless you tick it) attached to a feedback message

### 11. Platform

- [ ] Installable PWA with app icons, splash screens and shortcuts (Record, Search, Saved)
- [ ] Share target: share a GPX file or link into the app
- [ ] Deep links for every trail, list, activity and profile
- [ ] Pages pre-rendered on the server for search engines and link previews
- [ ] Multi-language from day one: English first, with all text ready for translation
- [ ] Open public API and data dumps

## Open data sources and licensing

Every data layer has a free, open source. The rule: we host the heavy parts ourselves (map tiles, terrain, search, routing) and only call shared public services lightly. Public OpenStreetMap servers forbid heavy use by apps and will block it.

### What a "trail" is

AllTrails' trails are curated routes: a start, an end, a line and stats. OpenStreetMap stores a network of paths plus named route relations, which isn't the same thing. So a trail in our database is a curated route built from three sources:

1. **OpenStreetMap hiking and walking route relations** (`route=hiking`, `route=foot`), imported automatically with names, distances and waymarks.
2. **Community routes** built in the route planner or published from recordings, then reviewed before going public.
3. **Official walks** from park agencies where the licence allows it (for example, CAPAD for park boundaries is CC BY 4.0).

Difficulty, time and surface are calculated from the line, elevation and OpenStreetMap path tags (`sac_scale`, `trail_visibility`, `surface`, `incline`), then adjusted by community votes.

Models in use since M1 step 2 (26 Nov 2026), all labelled as estimates in the app:
- **Elevation:** Mapterhorn terrain sampled every 25 m along the route (z12, about 16 m per pixel). Climb and descent ignore wobbles under 5 m. Checked against known summits: Black Mountain 809 m (812 m), Kosciuszko 2,225 m (2,228 m).
- **Route type:** a loop if OSM says `roundtrip=yes`, or if the two ends are within 300 m; otherwise one way.
- **Difficulty, walks:** effort km = km + 0.8 × climb per 100 m, raised by `sac_scale` where tagged. Easy, Moderate, Hard or Very hard.
- **Difficulty, bike:** `mtb:scale` where tagged, otherwise distance and climb.
- **Time:** walks 4.5 km/h plus 10 minutes per 100 m up; bike 12 km/h plus 6 minutes per 100 m up.

Added in M2 plan 6 (1 Dec 2026):
- **3D flyover:** camera pitch 60°, zoom 14, terrain exaggeration 1.5. The path is sampled every 25 m and the bearing looks 250 m ahead. Duration is 6 s per km, clamped to 20–90 s. **Photo tour:** pitch 50°, zoom 15.

Added in M2 (29 Nov 2026, `pnpm data:trails`; constants in `packages/core/src/features.ts` and `surface.ts`):
- **Surface:** each OSM way's `surface` (else the route's own) along the full route, in four classes. Sealed: asphalt, concrete, paved, paving stones, sett, wood, metal, chipseal. Gravel: gravel, fine gravel, compacted, pebblestone. Dirt: dirt, earth, ground, grass, mud, sand, unpaved, rock. Anything else, several values, or no tag is unknown, never guessed.
- **Points of interest:** water, toilets, parking, shelters and viewpoints within 200 m of the route. One of a kind per 50 m, so a car park mapped twice shows once.
- **Top sights:** named peaks, waterfalls, viewpoints, historic sites (not milestones or boundary stones) and caves within 300 m; peaks and waterfalls first, then nearest; at most 6. A short English description from Wikidata where OSM links one.
- **Feature tags:** views, waterfall, river, lake, beach, historic and cave when one is mapped within 200 m (inside counts as 0 m); forest when at least 30% of the route (sampled every 100 m) is inside mapped wood or forest. Each tag stores its evidence: the OSM feature, its distance and where along the route.
- **Suitability tags:** dogs from `dog=*` on the route, or on its ways (any way saying no means "not allowed on part of the route"; allowed needs every way to say so). Wheelchair from `wheelchair=yes` on the route or every way. Kid-friendly from `wheelchair=yes` or `stroller=yes`, or a mapped playground within 300 m of the start. Nothing is ever inferred from a missing tag.
- **Fire weather districts:** every district the route runs through, so the app can show the worst rating (see the fire danger row below).
- **Newest:** a trail's id is a UUIDv7 issued when we first see it, so "newest" sorts by the id's timestamp; no extra field.

Explore (M2 plan 3, 29 Nov 2026; constants in `packages/core/src/explore.ts`, `search.ts` and `apps/web/components/trail-map.tsx`):
- **Filters:** time under 1 h, 1 to 3 h, or over 3 h (from the estimate above). Distance within 10, 25, 50 or 100 km of the chosen place, measured to the start. A surface chip matches when that surface covers at least half the route (a route split evenly matches both); several surface chips match any of them. Feature and suitability chips must all match; "Dogs allowed (where tagged)" matches allowed or on a lead. A trail without the data a filter needs never matches it, and a chip no trail matches is hidden.
- **Search:** names lower-cased with accents and punctuation removed. Ranked exact name, then name starts with the query, then every word starts a word in the name, then a close spelling (1 letter wrong for words of 4 to 7 letters, 2 for 8 or more; words under 4 letters must match as typed), ties broken by distance. A trail also matches on its park, half a step lower. Up to 5 trails and 3 of each kind of place.
- **Map:** numbered clusters up to zoom 10 (50 px radius), start pins up to zoom 12, route lines from zoom 10.
- **On the device:** the chosen location, GPS rounded to about 100 m, 5 recent searches and 5 last-viewed trails, all in local storage and clearable.

Trail page (M2 plan 4, 30 Nov 2026; constants in `packages/core/src/steepness.ts`, `related.ts`, `weather.ts` and `conditions.ts`):
- **Steepness:** grade = rise ÷ run over windows of at least 100 m of the 120-point profile (window = `max(1, ceil(100 / stepM))` profile steps). Bands by absolute grade: flat under 5%, moderate 5 to under 10%, steep 10 to under 15%, very steep 15% or more. Max grade is the largest absolute window grade, rounded to a whole percent. The steepest-stretch sentence says the trail "is up to" that grade, since it can be a descent.
- **Nearby:** starts within 10 km of this trail's start, closest first, up to 4.
- **Similar:** same family, start within 100 km, length within ±30%, climb within ±30% or ±100 m (whichever is wider), not already in Nearby; ranked by `|ln(lenA/lenB)| + |gainA − gainB| / max(gainA, 100)`, up to 4. Trails without stats aren't similar to anything.
- **Weather cell:** `floor(lat × 10)` and `floor(lon × 10)`, id like `-354_1489`, forecast for the cell centre. Server cache 1 hour; on an upstream failure, serve the cached copy up to 6 hours old with its real fetch time, and don't ask Open-Meteo again for that cell for 10 minutes.
- **Rain in the last 72 hours:** the sum of the hourly rain before the forecast was fetched; "not known" when more than 6 of the 72 hours are missing.
- **Computed conditions,** checked for today and the next 2 days, earliest day named:
  - wet underfoot: 10 mm or more of rain in the 72 hours before the forecast was fetched;
  - heat: an hourly temperature of 32 °C or more between 9 am and 6 pm;
  - wind: gusts of 50 km/h or more on an exposed trail (a `views` tag, or a `peak` or `viewpoint` sight), or 70 km/h or more on any trail;
  - daylight (today only): "Start by {time} to finish before sunset at {sunset}" from the usual time; after that time, "Starting now, you'd finish after sunset at {sunset}." Not shown after today's sunset.
  - Hints are hidden, with a note, when the forecast is more than 6 hours old.

Alerts (M2 plan 5, 30 Nov 2026; rules in `packages/core/src/alerts.ts`):
- **Stale:** a feed is stale 60 minutes after its last good fetch, or if it has never been fetched. A stale feed is said to be stale, with the time of its last good data; a feed never fetched says "We couldn't check {feed} yet" with the time we tried. A failed fetch keeps the last good data.
- **Feeds fail rather than guess:** the worker fails a feed (keeping its last good copy) when RFS has no readable Last-Modified, ESA has no readable lastBuildDate, under a quarter of NPWS alerts name a park or walking track, or a feed's output doesn't fit the file's schema. One feed failing never stops the other two.
- **Closed:** a trail shows "Closed" only when a current NPWS closure names the whole park, or the trail's own whole track.
- **Matching a named track:** the alert's track name, normalised, equals the trail's name, and either the alert lists the trail's park or the track's point is within 5 km of the trail's bounding box. A track that is only part closed shows as "Part of this track is closed". An alert naming any other walking track within 5 km of the trail's bounding box is a park alert for the trail (never "Closed"), because NPWS often names only a track.
- **No alerts:** said only when NPWS is up to date, online, and lists nothing for the park or nearby tracks: "NSW NPWS lists no alerts for this park or nearby tracks." A trail outside any park says "NSW NPWS lists no alerts for tracks near this trail." under the same conditions; when NPWS is stale or never read it says that instead.
- **Other alerts:** any other current alert shows as a park alert. Order: current closures and bushfires, upcoming closures and bushfires, then current safety warnings, notices and park fire bans (shown last and quieter), then upcoming ones of those; so a closure never folds into "N more". "Closed" or "Part closed" heads the alert that causes it. Upcoming alerts show as "Coming up".
- **Fire danger:** the worst rating across the trail's districts, for today's date in Sydney; "not in the latest data" if any one of them lacks today. ACT ratings and bans come from ESA, NSW from RFS. A border trail uses every district's feeds.
- **NPWS text:** type, headline, times and a link only, until NPWS gives permission to republish more.
- **Known limit:** times show in Sydney time. The 4 trails in the Far Western district (Broken Hill, 30 minutes behind) show times 30 minutes off.

### Source table

| Layer | Source | Licence and terms | How we use it |
| --- | --- | --- | --- |
| Trails, paths, POIs, parking, toilets, water | [OpenStreetMap](https://www.openstreetmap.org) | ODbL; credit "© OpenStreetMap contributors" | Daily diff import into our own PostGIS database; never call the editing API for reads |
| Basemap vector tiles | [Protomaps basemap](https://docs.protomaps.com/basemaps/downloads) (PMTiles), extracted for our regions | Built from OSM, so ODbL applies | Self-hosted single file on object storage behind a CDN; also the source for offline downloads |
| Basemap fallback | [OpenFreeMap](https://github.com/hyperknot/openfreemap) | Free, no key, no limits; provided as-is | Backup style for web if our tiles fail; not used for offline |
| Hiking overlay (trail colours, difficulty, our routes) | Our own tiles built with Planetiler or Tippecanoe | ODbL produced work | Custom vector layer on top of the basemap |
| Terrain, hillshade, 3D | [Mapterhorn](https://protomaps.com/blog/mapterhorn-terrain/) (Copernicus 30 m global plus finer national data) | Open; attribution to Mapterhorn and its sources | Self-hosted PMTiles extract for our regions; terrain-RGB for MapLibre 3D and elevation profiles |
| Elevation for stats | Same terrain tiles, sampled on the server | As above | Elevation gain, loss and profile for every trail and recording |
| Weather forecast | [Open-Meteo](https://open-meteo.com/en/pricing) | Data CC BY 4.0. Free API is non-commercial with fair use; paid plans and self-hosting are available | Cache per grid cell for an hour; move to a paid plan or self-host before launch traffic (see Costs) |
| Fire danger and bans (NSW and ACT first) | NSW: [RFS `fdrToban.xml`](https://www.rfs.nsw.gov.au/feeds/fdrToban.xml); ACT: [ESA `firedangerrating.xml`](https://esa.act.gov.au/feeds/firedangerrating.xml) (data.act.gov.au dataset 7zub-jyjj) | RFS feed is CC BY 3.0 AU; ESA feed is CC BY 4.0 | Poll every 20 minutes (every 30 minutes until 11 Dec 2026) by the conditions worker (`apps/worker`, `WORKER_ROLES=conditions`, Railway cron); file at tiles.trailaroo.com/conditions/alerts.json, read by the app through its own `/conditions/alerts.json` (60-second cache), and the service worker keeps the last copy for offline. The RFS issue time comes from the HTTP Last-Modified header. ACT ratings and bans come from ESA, not RFS's copy. Shown on the trail page and as closure badges on Explore. Each trail stores the districts its route runs through (`pnpm data:trails`): the feed defines every district as a list of councils, and the council boundaries come from OpenStreetMap (admin_level=6). The ACT is one area. Jervis Bay Territory isn't in the feed, so its trails have no district and show as not tracked |
| Park closures and alerts | NSW NPWS JSON, the feed NPWS's own alerts page uses: `https://api-prd.nswparks.cloud/api/v1/AlertsClosures/alerts/AD1E62CD-1182-456A-9397-EB08FF3EC793` (the [RSS feed](https://www.nationalparks.nsw.gov.au/safety/alerts-subscribe) looked frozen: its newest item was 20 Oct 2026); other states to follow | Site content CC BY 4.0, © State of NSW and DCCEEW. No published API terms: ask NPWS for permission to republish, and mention the JSON use | Poll every 20 minutes by the same worker and file as above. Match alerts to parks and trails (rules under Models in use); show prominently, headline only until NPWS permits more |
| Park boundaries | [CAPAD 2024](https://data.gov.au/data/dataset/erin-collaborative-australian-protected-areas-database-capad-2024-terrestrial-/resource/34fa7e50-5aba-45bd-ab91-3c1a391e0087) (pipeline download: `https://fed.dcceew.gov.au/api/download/v1/items/ec356a872d8048459fe78fc80213dc70/geojson?layers=0`, 350 MB, saved to `.data/capad/capad-2024-terrestrial.geojson`) | CC BY 4.0 | Park names on trails, park pages and park stamps. Privately governed areas are left out so landholders are never named |
| Place search | Built-in place list from OSM and CAPAD (`packages/core/data/places.json`, about 170 KB gzipped); [Photon](https://github.com/komoot/photon) (self-hosted) later | ODbL (OSM), CC BY 4.0 (CAPAD); Photon is Apache 2.0 | M2: towns and suburbs, parks, peaks, lakes, waterfalls and lookouts, searched in the browser; Photon when we go Australia-wide or global |
| Routing for the route builder | [BRouter](https://wiki.openstreetmap.org/wiki/BRouter) (hiking, MTB, road, gravel and car profiles), self-hosted | Open source | Snap-to-trail routing, with freehand drawing if routing fails |
| Points of interest, descriptions | OSM tags plus Wikidata and Wikipedia | CC0 (Wikidata), CC BY-SA (Wikipedia) | Top sights, short descriptions with attribution. The nightly build asks the Wikidata API (`wbgetentities`) only for items it hasn't seen, and caches the answers |
| Photos (seed) | Wikimedia Commons geosearch, Panoramax | Per-photo free licences; show credit on each | Seed trail pages until community photos arrive |
| Photos (community) | Our users | CC BY or CC BY-SA, chosen at upload | Primary photo source |

### Licensing rules for the build

- **Attribution everywhere a map shows:** OpenStreetMap, Protomaps, Mapterhorn, Open-Meteo and park agencies, with an "About this data" page per trail.
- **ODbL share-alike:** our trail database mixes OSM data with community edits, so it counts as a derivative database. We publish it as a downloadable dump under ODbL. That fits the open mission and removes the legal question ([OSMF licence FAQ](https://osmfoundation.org/wiki/Licence_and_Legal_FAQ)).
- **Reviews, photos and recordings** are licensed separately (CC BY-SA for text, the uploader's choice for photos). Users can delete their own content.
- **Code:** AGPL-3.0 so anyone running a modified public copy shares their changes.
- **Fixes go upstream:** a geometry or tag fix to a trail goes back to OpenStreetMap through the user's own OSM account (OAuth), never as a bulk edit by us.

## PWA platform realities

The single biggest risk is GPS recording. A web app cannot record location while the phone is locked or the app is in the background, on iPhone or Android. Everything else AllTrails does can be matched in a PWA. Recording needs a deliberate design, and probably a thin native wrapper later.

### What a PWA can and can't do (late 2026)

| Capability | iPhone (installed to Home Screen) | Android (Chrome) | What we do |
| --- | --- | --- | --- |
| GPS while app is open and screen on | Yes | Yes | Core recording path |
| GPS with screen locked or app in background | No | No | Keep screen on; detect and repair gaps; native wrapper option (below) |
| Keep screen on (Wake Lock) | Yes, from iOS 18.4 | Yes | Default on during recording, with a dimmed "pocket mode" screen |
| Push notifications | Yes, installed app only, from iOS 16.4 | Yes | Condition alerts, replies, list updates |
| Background sync or upload | No | Yes (Background Sync) | Outbox in IndexedDB, flushed on open, on reconnect and when the app becomes visible |
| Large offline storage | Up to about 60% of disk per site; installed apps exempt from Safari's 7-day wipe | Large, based on free disk | Request persistent storage; show usage; warn before eviction risk |
| Install prompt | None; users add it manually through Share | Yes | Custom install guide per platform |
| Vibration for alerts | No | Yes | Off-route alerts use sound and a visual banner on iPhone |
| Camera, compass, share | Yes | Yes | Photos, compass bearing, share sheet |

Sources: [progressivewebapps.com iOS guide (Sept 2026)](https://progressivewebapps.com/platforms/ios-safari/), [MobiLoud iOS PWA guide](https://www.mobiloud.com/blog/progressive-web-apps-ios/), [Chrome on Android pauses location in the background](https://bugzilla.mozilla.org/show_bug.cgi?id=784505).

### Recording strategy

1. **Screen-on recording (default).** Wake Lock holds the screen on. A black "pocket mode" screen with large stats saves battery on OLED phones. Every point is written to IndexedDB immediately, so nothing is lost if the app crashes.
2. **Gap detection and repair.** If the app is backgrounded, the recording pauses and marks a gap. When the user returns, we show the gap and offer to snap it to the trail or join it with a straight line. Distance from repaired gaps is flagged.
3. **Honest messaging.** Before the first recording, a one-screen explainer says to keep the app open, with tips for battery.
4. **Import from other recorders.** GPX, FIT and TCX import, plus the share target, means a recording from a watch or a native tracker app can be added in two taps.
5. **Native wrapper (recommended, same codebase).** A thin Capacitor shell around the same web app adds true background GPS, vibration and reliable uploads. It ships to app stores as "Trailaroo" alongside the web version. See Open questions: this is the one place where web-only can't match AllTrails.

### Offline maps

- Public OpenStreetMap tile servers forbid bulk downloading for offline use, so we host our own tiles (see Data sources).
- A trail download pulls every map tile within 5 km of the route (zooms 0 to 14) and terrain tile (zooms 0 to 11), the trail data, its page and the weather. Our map files stop at those zooms, and the map enlarges the last one beyond them, as it does online. The ones measured came to about 1.4 to 6 MB of map and terrain. The exact size is shown once it's downloaded, because working it out first would cost extra requests on every trail page.
- Tiles are stored in IndexedDB. Every map in the app looks there first, then on the network.

### iPhone-specific handling

- Detect whether the app is installed (`navigator.standalone` and display mode). If not, show a short install guide before offline downloads or push, because those depend on it.
- Check the push subscription on every launch, because iOS has no event when a subscription changes.
- Make the splash screens and icons with Apple's own tags, since iOS ignores some manifest fields.

## Architecture and tech stack

One TypeScript monorepo, one API, our own copies of the heavy open-data services, and map files served from a CDN. This keeps hosting cheap and lets the app work fully offline.

```mermaid
flowchart TB
  subgraph Phone["On the phone (installed PWA)"]
    IDB["IndexedDB<br/>recording, outbox, downloads"]
    APP["App (Next.js + MapLibre)<br/>Explore, trail pages, record"]
    SW["Service worker<br/>app shell, offline pages"]
  end
  subgraph CF["Cloudflare"]
    CDN["CDN + R2 storage<br/>basemap, terrain and photo files"]
  end
  subgraph RW["Railway"]
    WEB["Web (Next.js)<br/>pages for search engines"]
    API["API (Hono)<br/>reads, writes, public API"]
    WRK["Worker (BullMQ)<br/>imports, stats, tiles, alerts"]
    PG[("Postgres + PostGIS")]
    RD[("Redis")]
    PH["Photon<br/>place search"]
    BR["BRouter<br/>route planning"]
  end
  subgraph SRC["Open data sources"]
    OSM["OpenStreetMap<br/>daily changes"]
    MT["Protomaps basemap<br/>Mapterhorn terrain"]
    OM["Open-Meteo<br/>cached hourly"]
    FEEDS["RFS, NPWS alerts<br/>CAPAD parks"]
  end
  SW -- tiles, photos --> CDN
  APP -- pages --> WEB
  APP -- data, sync --> API
  WEB --> API
  API --> PG & RD & PH & BR
  WRK --> PG & RD
  WRK -- tile builds --> CDN
  SRC -- imports --> WRK
```

The phone reads map tiles straight from the CDN and keeps a copy for offline use. Everything else (trails, reviews, recordings) goes through the API. The worker pulls open data on a schedule, rebuilds stats and tiles, and polls official alerts.

| Layer | Choice | Why |
| --- | --- | --- |
| Language and repo | TypeScript, pnpm + Turborepo monorepo | One language end to end; shared types between app and API |
| Web app | Next.js (App Router), Tailwind, Radix-based components | Server-rendered trail pages for search engines and link previews; large ecosystem; familiar to Claude Code |
| Maps | MapLibre GL JS, PMTiles protocol | Open source, vector maps, 3D terrain, works with our own tile files |
| Offline | Serwist (service worker), Dexie (IndexedDB) | App shell caching, tile packs, outbox and crash-safe recording |
| API | Hono on Node with Zod and OpenAPI | Small, fast, typed; the same API is public for others to build on |
| Database | Postgres 16 + PostGIS, Drizzle ORM | Spatial queries (near me, inside a park, overlaps) are built in |
| Background jobs | BullMQ on Redis | OSM imports, stats, tiles, feeds, notifications, overdue alerts |
| Auth | Better Auth | Passkeys, magic links and Google (Apple in M8); self-hosted, no per-user fees |
| Files | Cloudflare R2 + CDN | Free egress for tiles and photos |
| Search | Postgres full text + trigram for trails; Photon for places | Typo-tolerant, location-biased, self-hosted |
| Routing | BRouter (hiking profiles) | Light, with a customisable profile per activity family |
| Tile building | Planetiler, Tippecanoe, pmtiles CLI | Standard open tools for basemap extracts and our overlay |
| Push and email | Web Push (VAPID), Resend | Native notifications on installed apps; email fallback |
| Monitoring | Sentry, uptime checks | Errors and broken feeds caught fast |
| Testing | Vitest, Playwright, axe | Unit, end-to-end including offline, and accessibility checks in CI |
| Native wrapper (optional) | Capacitor | Same code in the app stores, adds background GPS |

## Data model

Postgres with PostGIS holds everything. Geometry is stored in WGS84 (`geometry(MultiLineStringZ, 4326)` for tracks: one piece per stretch between manual pauses and unrepaired gaps, so a stretch we didn't record is never drawn or counted as a straight line). Every user-generated table has `created_at`, `updated_at`, `deleted_at` (soft delete), `visibility` and `license`. IDs are UUIDv7, so they sort by time and can be created offline on the phone.

| Table | Key fields | Notes |
| --- | --- | --- |
| `users` | handle, display\_name, avatar, home\_area (point + radius), units, locale, bio, osm\_user\_id | Email and passkeys live in the auth tables |
| `trails` | slug, name, geom, start\_point, length\_m, gain\_m, loss\_m, max\_elev\_m, route\_type, activities\[\], difficulty\_by\_activity (jsonb), est\_time\_by\_activity (jsonb), surface\_breakdown (jsonb), tags\[\], park\_id, region\_id, source (osm, community, official), osm\_relation\_id, status (draft, review, published, closed), rating\_avg, rating\_count, popularity\_score | Stats recomputed by a worker whenever geometry changes |
| `trail_versions` | trail\_id, geom, fields (jsonb), editor\_id, reason | Full edit history and rollback |
| `trail_segments` | trail\_id, seq, geom, surface, sac\_scale, grade, osm\_way\_id | Drives the surface bar, steepness colouring and conditions per segment |
| `parks` | name, geom (multipolygon), agency, capad\_id, website | From CAPAD and OSM |
| `pois` | type (viewpoint, peak, water, toilet, parking, shelter, campsite, waterfall, historic), name, geom, osm\_id, wikidata\_id | Top sights and map icons |
| `photos` | owner\_id, trail\_id, activity\_id, point, taken\_at, width, height, blurhash, license, caption, alt\_text, moderation\_state | Originals private; public variants with location data removed except for trail photos the uploader pins |
| `reviews` | trail\_id, user\_id, rating, body, tags\[\], conditions\[\], parking, difficulty\_felt, hiked\_on, activity\_id | One review per user per trail per hike date |
| `condition_reports` | trail\_id, user\_id, type, note, photo\_id, point, expires\_at, confirmations | Expire automatically: mud after 3 days, closures until cleared |
| `alerts` | source (npws, rfs, esa), external\_id, title, body, severity, geom, park\_id, valid\_from, valid\_to | Official feeds, matched to trails by geometry |
| `activities` | user\_id, trail\_id (optional), type, started\_at, duration\_s, moving\_s, distance\_m, gain\_m, geom, gaps (jsonb), device, visibility | The recorded track; raw points stored in `activity_points` or as a compressed blob |
| `activity_points` | activity\_id, seq (the phone's own number for the point), t, lon, lat, ele, accuracy, speed | Not partitioned yet (planned: by month); can be dropped after the track is simplified, if the user chooses |
| `routes` | owner\_id, name, geom, waypoints (jsonb), days (jsonb), stats | Custom routes from the planner |
| `lists` / `list_items` | owner\_id, name, visibility (private, link, public), collaborative, cover\_photo; item = trail or route + note + order | Favourites is a system list |
| `follows` | follower\_id, followee\_id | Users and public lists |
| `likes`, `comments` | target\_type, target\_id, user\_id, body | Polymorphic on reviews, activities and photos |
| `edit_suggestions` | trail\_id, user\_id, diff (jsonb), state, reviewer\_id, osm\_changeset\_id | Feeds moderation and OSM upload |
| `reports` | target\_type, target\_id, reporter\_id, reason, state, resolution | Content moderation queue |
| `reputation_events` | user\_id, kind, points | Drives contributor trust levels |
| `push_subscriptions` | user\_id, endpoint, keys, platform, last\_seen | Re-checked on every launch |
| `popular_times` | trail\_id, dow, hour, score, sample\_n | Aggregated nightly from consenting users' activities; hidden when the sample is too small |
| `heatmap_tiles` | z, x, y, data | Built nightly from public activities, with privacy zones removed |

**On the phone (IndexedDB, via Dexie):** cached trails, offline tile packs, an outbox of unsent writes (each with an idempotency key), the activity being recorded with every GPS point, and draft reviews and reports.

**Sync rule:** the server is the source of truth for shared data. Each person's own writes are saved on the phone first and replayed in order. Conflicts on a user's own records resolve as last write wins, with history kept.

## Community, moderation, trust and safety

A community-run trail app lives or dies on data quality. Wrong closures or fake reviews can get someone hurt. So we use trust levels, fast moderation and expiry, not a free-for-all.

**Trust levels**

| Level | How you get it | What it unlocks |
| --- | --- | --- |
| 0. New | Sign up | Reviews and photos (held for checks for the first 3), condition reports, lists |
| 1. Member | Verified email, 7 days old, 3 approved contributions | Instant publishing of reviews and photos; suggest edits |
| 2. Trusted | 25 approved contributions, no upheld reports | Edits to descriptions and tags go live, with a review window; confirm or clear condition reports |
| 3. Steward | Granted by moderators, or verified park or club staff | Approve new trails, mark official closures, moderate a region |
| Staff | The project team | Everything, including bans and legal takedowns |

**Content pipeline**

1. Automated checks on every post: spam and abuse text classifier, image safety check, duplicate detection, rate limits and new-account limits.
2. Anything flagged goes to a moderation queue with clear reasons. Stewards handle their region; staff handle escalations.
3. Users can report anything. Three independent reports hide content until reviewed.
4. Every decision is logged and can be appealed.

**Data quality**

- New trails need a GPS track or snapped route plus two independent confirmations before they show in search.
- Condition reports expire by type, and anyone who hiked recently can confirm or clear them.
- Official alerts always outrank community reports.
- Geometry edits that change length by more than 10% go to a steward.
- Duplicate trails are detected by geometry overlap and merged with history kept.

**AI features, used carefully**

- Review summaries cite the reviews they draw from and are labelled as AI. Hidden when there are fewer than 10 reviews. To keep costs to a few dollars a month they use the smallest capable model, run in a weekly batch, and only regenerate when a trail has new reviews; if funding runs out they switch off and reviews still show.
- Descriptions generated from data are labelled "Generated from map data" until a person writes or edits one.
- No AI-made photos, ever.

**Governance**

- Public code of conduct, contributor terms and moderation policy.
- A plan for an independent nonprofit or foundation once the community grows (see Open questions).
- Transparency report every 6 months: takedowns, appeals, data requests.

## Privacy, outdoor safety, accessibility

### Privacy

- **Privacy zones:** default 500 m around home and any saved place. Tracks inside a zone are trimmed before anyone else sees them, including in heatmaps and popular times.
- **Private by default:** recordings are private until the user chooses otherwise. Profiles can be private.
- **Location data stays minimal:** no location history outside recordings, no background tracking, no selling or sharing location data, no ad trackers. Analytics are first-party and cookieless: Lighthouse, Vexto's own, which stores no IP addresses, cookies or personal details (decided 10 Dec 2026; see the Privacy page).
- **Photo metadata:** location and camera data are removed from public copies unless the photo is pinned to a trail on purpose.
- **Automatic checks (added 2 Dec 2026):** before a review, report or photo is published, its text and the photo (with location and camera data already removed) are sent to Cloudflare Workers AI, where Llama 4 Scout checks them for spam and abuse and suggests alt text (Claude Haiku through Anthropic's API can be used instead; see Decisions, 5 Dec 2026). Nothing else about the person is sent. Cloudflare doesn't train on it or keep it after the request. If Claude is used instead, Anthropic doesn't train on API data but keeps it for up to 30 days under standard terms (no retention needs a separate agreement, which we don't have). This is named in the privacy policy at launch.
- **Rights:** full export (JSON, GPX, original photos) and one-tap account deletion that cascades within 30 days. Built to meet the Australian Privacy Act and GDPR from day one, since the app is global.
- **Aggregates need enough people:** popular times and heatmaps only show when at least 20 different people contributed to that hour or tile.

### Outdoor safety

- **Before you go:** daylight check ("you'll finish about 40 min after sunset at your pace"), fire danger and total fire bans, closures, heat warnings, and a short gear checklist for longer or harder trails.
- **Trip plan and overdue alert:** share your route and expected finish time with chosen contacts by link, SMS or email. If you haven't finished by then plus a grace period, they get an alert with your last known position. The alert is sent by our server, so it works even if your phone dies.
- **Live location sharing:** while recording, contacts can follow a live link. Because a PWA can't send location while backgrounded, the link shows the last update time clearly.
- **On trail:** off-route alerts, route back to start, a compass bearing, and an emergency screen showing your coordinates in several formats, how far it is to the trail's start and local emergency numbers (000 and 112 in Australia).
- **Signal map (added 25 Nov 2026):** during recording, consenting users anonymously log where their phone gains or loses mobile data. Aggregated into a coarse "last known signal" layer on trail maps and the emergency screen ("signal was last seen 1.2 km back towards the car park"). Shown only once 5 or more people have contributed to a spot, never per person, and labelled as data signal, not a guarantee you can call 000.
- **Honest limits:** a visible note that the app isn't a substitute for a map, compass, a personal locator beacon and telling someone your plans. The PLB recommendation is shown for remote trails.
- **Liability:** terms of use say information is community-supplied, with clear warnings; official alerts are shown as official.

### Accessibility

- Target WCAG 2.2 AA, tested with VoiceOver, TalkBack and NVDA.
- Every map view has a text or list version: trail lists, a table version of the elevation profile, turn-by-turn text for routes.
- Colour is never the only signal: difficulty uses colour plus a shape and a word.
- Touch targets of at least 44 px; respects reduced motion, larger text and high contrast settings.
- Accessible trails: a filter for wheelchair, pram and low-vision friendly trails, using OSM tags (`wheelchair`, `smoothness`, `incline`, `width`) plus community verification.
- Alt text on every photo, prompted at upload with an AI suggestion the user can edit.

## Design system and UX

The AllTrails look in your screenshots (near-black background, a bright lime green for primary actions, big photo cards, a clean sans-serif) works well outdoors. We'll keep its strengths but give the app its own identity rather than copying it.

**Direction**

- **Golden hour (chosen 25 Nov 2026, see Decisions).** Photo-led and warm, like a good travel magazine that also happens to be a precise tool. Follows the phone's light or dark setting, with a quick switch; light is better in bright sun, dark saves battery and suits early starts.
- **Colours.** Deep eucalypt green for actions in light mode, wattle gold in dark mode and for highlights; routes in burnt orange so they stand out on green maps. Every pair passes contrast checks in both modes. Difficulty colours stay universal: green for easy, amber for moderate, red for hard, black for very hard, each paired with a shape.
- **Type:** Fraunces (open licence) for headlines and Public Sans for everything else, with clear tabular figures for stats, sized for reading while walking.
- **Photos first, honest fallback.** Real, credited photos lead every trail card and page; a trail without one gets a drawn cover of its route, never a stock image.
- **Components:** cards, chips, bottom sheets, a stats row, a map with its controls, an elevation chart, a rating summary, a condition badge and an install guide. All are built once in a shared library and documented in Storybook.

**UX principles**

1. **One thumb.** Primary actions sit at the bottom; the map can be used with one hand.
2. **Glanceable on the trail.** Navigation screen: 3 big stats, high contrast, no small text; works in gloves (large targets).
3. **Map and list are equal.** Every list can flip to a map and back with the same filters.
4. **No dead ends offline.** Every screen says what works offline and what doesn't.
5. **Earn every prompt.** No upsells, at most one notification permission ask (after the first saved trail), and install prompts only when they unlock something (offline or push).
6. **Fast.** Skeleton loading, optimistic writes, images in modern formats with blur placeholders, and a JavaScript budget of 200 KB for first load excluding the map library.

**Navigation**

Bottom tabs: Explore, Saved, Record (centre), Activity, You. "For you" lives at the top of Explore, so the tabs stay at five with Record in the middle, the most-used action on the trail. On desktop the same structure becomes a left sidebar with list and map side by side.

**Before building:** produce mock-ups of the main screens (Explore, Trail page, Record, Saved, Activity, Profile) and agree the look first. This avoids re-styling dozens of screens later.

## Build order

Everything ships before the public launch, but it's built in nine milestones, each depending on the one before. The order means real data comes first, so every screen is built and tested on actual trails rather than fake ones.

```mermaid
flowchart TB
  subgraph P1["Foundations"]
    M0["M0 First trails live: real ACT trails as list, map and trail pages on trailaroo.com; installable; CI"] --> M1["M1 Real trail data: 300+ ACT and NSW trails, elevation, difficulty and time, parks, map labels, filters, tiles on R2, nightly refresh"]
  end
  M1 --> G1{{"Gate: real ACT trails load with correct length, elevation and time"}}
  subgraph P2["Core app"]
    M2["M2 Explore and trail pages, place search, fire danger and park alerts"] --> M3["M3 Community: accounts, Postgres + API, reviews, photos, lists, conditions, moderation"]
  end
  G1 --> M2
  M3 --> G2{{"Gate: browse, save and review work end to end on a phone"}}
  subgraph P3["On the trail"]
    M4["M4 Record and navigate"] --> M5["M5 Offline and install"]
  end
  G2 --> M4
  M5 --> G3{{"Gate: a full hike downloaded, navigated and recorded in flight mode"}}
  subgraph P4["Complete"]
    M6["M6 Plan and social"] --> M7["M7 Safety and polish"]
  end
  G3 --> M6
  M7 --> G4{{"Gate: every feature checklist ticked and accessibility audit passed"}}
  G4 --> M8["M8 Native wrapper, closed beta, public launch"]
```

Each gate is a hands-on test on a real phone. The next phase starts only once the gate passes. A closed beta with local walking clubs runs before anything is public.

### Acceptance checks per milestone

**M0 First trails live** (reshaped 25 Nov 2026 so the first milestone ends with something people can use; plumbing arrives in the milestone that needs it)

- [x] Real ACT trails from OpenStreetMap are live on trailaroo.com as a list, a map and trail pages that match the mock-ups (37 trails, 25 Nov 2026)
- [x] The app installs to the Home Screen and reopens visited pages in flight mode on iPhone and Android (checked on a phone, 25 Nov 2026)
- [x] A fresh clone runs with one command; CI blocks merges on lint, types, tests and accessibility checks (ruleset "main: CI must pass")
- [x] Running cost is under US$10 a month (checked 11 Dec 2026, from Railway's billed usage for 3 to 10 Dec: web, API, PostGIS and the cron jobs together use about 0.22 GB of memory on average and almost no CPU, about US$2.20 a month at $10 per GB and $20 per vCPU; the 0.85 GB database volume and 0.2 GB a week of egress add about US$0.20. R2, Sentry, Resend and GitHub Actions stay inside their free tiers, and AI calls are capped at US$5 a month)

**M1 Real trail data** (reshaped 25 Nov 2026, like M0: everything a hiker sees stays, plumbing moves to the milestone that needs it)

- [x] At least 300 ACT and NSW trails across activity families, mostly from OSM walking and MTB route relations, with lengths taken from the mapped routes and climb checked against known summits (done 27 Nov 2026: 375 trails, walking and mountain-bike, filtered to the real NSW and ACT borders; trails whose map data has gaps over 10% of their length are left out (8 on 27 Nov). Comparing with published park figures (`pnpm data:check`) can't prove 2%: only 5 of 24 match, mostly because parks round to the nearest 0.5–1 km and measure from different starts. The comparison with real GPS tracks moved to M4, where people's own recordings supply them; see Decisions made). Later sources: named OSM paths assembled into walks, official park walks where the licence allows, and routes contributed by clubs
- [x] Every trail shows elevation gain, an elevation profile, difficulty and estimated time from Mapterhorn terrain, and its park name from CAPAD; the preview banner no longer says "length only" (done 26 Nov 2026: stats on all 383 trails; 154 run mostly (40% or more) through one protected area and show its name; the rest are in state forests, towns or crown land, which CAPAD doesn't cover)
- [x] Map shows place and feature names from fonts we host; Explore has difficulty, length, elevation and activity filters and sorting (step 2: difficulty, length and activity filters, sort by distance, length or climb; step 4: place, peak and water names with Noto Sans glyphs and icons served from the app, Latin ranges only; done 27 Nov 2026: climb filter under 100 m, 100 to 300 m and over 300 m, split there because the median trail climbs about 30 m)
- [x] Map, terrain and trail tiles served from R2 through the Cloudflare CDN; the app never calls public OSM servers (step 4: basemap z0–14 (355 MB) and Mapterhorn terrain z0–11 for hillshade (332 MB) for the region bounding box, each under the CDN's 512 MB cache limit, built and uploaded by the monthly "Map tiles" GitHub Action; R2 keys live only in GitHub secrets. Decision: the trail overlay stays a static GeoJSON file until about 1,000 trails. Done 27 Nov 2026: live on trailaroo.com, the CDN cache is purged after each monthly upload, and the e2e test checks that the map loads only from our own servers)
- [x] A free nightly GitHub Action rebuilds the trail data from OSM and opens a PR when it changes; a failed rebuild raises an alert (step 5, 27 Nov 2026: `.github/workflows/data-refresh.yml`, 3–4am Canberra time. It ignores a new import date with no trail changes, lists added, removed and changed trails in the PR, starts CI on it, fails if over 10% of trails vanish in a night, and opens an issue when a run fails. Checked 30 Nov 2026: failed runs raised issue #16. The repo setting "Allow GitHub Actions to create and approve pull requests" must be on, or the PR step fails. With it on, the run opened data PR #20)
- [x] Running cost still under US$10 a month (trail data stays a built file; no database yet. Checked 27 Nov 2026: the web service uses about 0.14 GB of memory and almost no CPU, about US$1.50 a month at Railway's rates; R2 and GitHub Actions are inside their free tiers)

**M2 Explore and trail pages**

- [x] Place search ("Find cities, parks and peaks") through a built-in place list that the browser searches locally (decided 27 Nov 2026, see Decisions made; Photon stays the plan for Australia-wide or global)
- [ ] Fire danger and park alerts polled every 30 minutes, matched to trails, always shown with source and time and never past expiry; a stalled feed shows as stale and raises an alert (built 30 Nov 2026, M2 plan 5; ticked once the maintainer has set up the Railway cron service, seen a few runs and seen the stale banner and the Sentry alert fire)
- [x] Every element in the Feature inventory for Explore and Trail page is present (read as everything that works without accounts, recordings or offline storage; the rest moved to M3–M7 checks)
- [x] Trail pages are server-rendered with correct titles, previews and structured data (checked 1 Dec 2026: `apps/web/e2e/seo.spec.ts` reads the raw server HTML for the title, Open Graph and Twitter tags, canonical link and `TouristAttraction` JSON-LD with the cover image; the Hermitage Foreshore Walk page serves the same)
- [ ] Lighthouse 95+ on a mid-range Android over throttled 4G (measured 1 Dec 2026, median of 3: trail 99, but home 79 and Explore 88, so not ticked. Home: full-size JPEG hero and mood photos; the fix is responsive image variants. Explore: 491 ms of blocking time on first load, which was 14 ms at plan 4. Cause found and fixed 1 Dec 2026: once the conditions worker published real alerts, Explore checked every trail against every alert on load; that check now runs about 9 times faster and Explore is back to 100 (38 ms), so only home keeps this unticked. Home's photos were resized on 2 Dec 2026 (79 to 87, LCP 5.6 s to 4.1 s); the rest of the gap is first-load JavaScript competing with the hero on 4G. Later on 2 Dec, zod/mini was dropped from home and the headline font cut from 121 to 50 kB (87 to 93, LCP 3.3 s); most of what still competes with the hero is React and Next.js, so the last 2 points need a trade-off, such as a lower-quality hero photo. See docs/perf/2026-11-28-m2-baseline.md)
- [ ] First visit: in a hallway test with 5 people who have never seen the app, each can say what it is and open a trail near them within 30 seconds (kit in docs/hallway-test/, 1 Dec 2026; "what it is" is judged from a 5-second look at the home page, and the 30 seconds is the time to open a trail near them, one that starts within about an hour's travel)

**M3 Community**

- [x] Sign-in with passkey, magic link and Google works in the browser and the installed app on iPhone and Android (built 2 Dec 2026, M3 plan 4, with e2e for the emailed code and link; ticked once the maintainer has set up Google OAuth and Resend and signed in on an iPhone and an Android phone, in the browser and the installed app. 9 Dec 2026: the emailed code works in the browser and installed app on Android and in iPhone Safari and the installed app on the iOS 27.2 simulator; 15 Dec 2026: Google sign-in is live (Google Auth Platform project Trailaroo, in production, sign-in scopes only) and Google, a passkey and the emailed code all worked on a real iPhone and an Android phone, in the browser and the installed app; Google opened the existing account for the same email. In the installed iPhone app the emailed code is the way in, because a link from Mail opens in Safari (Decisions > Sign-in email). Sign-in is only set up for trailaroo.com, not www.trailaroo.com)
- [x] Trails move into Postgres + PostGIS behind the Hono API (needed once users write reviews, lists and reports); the web app reads from the API (built 2 Dec 2026, M3 plans 2 and 3, tested on PostGIS in CI and with an API-outage e2e; live 7 Dec 2026: Postgres and the API run on Railway, the database has no public address, and trailaroo.com reads from the API)
- [x] A new user posts a review with photos in under 30 seconds (built 2 Dec 2026, M3 plans 6 and 7; the e2e times a new member from the open review sheet to the "waiting for a moderator" receipt, under 30 seconds at desktop and phone sizes (without a photo); ticked once timed on a real phone with a photo. 9 Dec 2026: R2 photo storage is live and a review with a photo was posted from an Android phone, but by a staff account and not timed. 15 Dec 2026: timed on a real phone with a photo, from a new account signed in with Google: under 30 seconds from tapping Write a review to the "waiting for a moderator" receipt)
- [x] Moderation queue, reports, trust levels and appeals work; location data is removed from public photos (built 2 Dec 2026, M3 plans 5, 7, 10 and 11: API tests for every rule, an e2e of remove, appeal and restore by a second moderator, and metadata stripping tested on GPS-tagged JPEG and HEIC files; ticked once merged and tried on the live site. 9 Dec 2026: location data is confirmed removed from a live photo served from photos.trailaroo.com. Tried live on trailaroo.com the same day: a new member's review waited in the queue and was approved, then reported, removed with a reason, appealed and restored, each step logged and shown to the member. With one moderator, that moderator decides the appeal; a second moderator is required once there is one)
- [ ] Official alerts appear on the matching trails within 30 minutes (the app side is tested: matched alerts show on trail pages with source and time, and a newer alerts file shows within 3 minutes on a page that is open and visible; a hidden page skips the timer and loads the file as soon as it is shown again. Worst case is the worker's 20-minute poll, which Railway starts 1 to 4 minutes late (a real gap of 21 to 24 minutes), a run of about 10 seconds, the 60-second cache and, on a page already open and visible, its 3-minute reload: about 28 minutes (on 11 Dec 2026 the poll moved from every 30 minutes to every 20, and the open-page reload from 5 minutes to 3, for this). Measured live on 11 Dec 2026: NPWS published "Bushfire - Palmyra Trail, Ropes Crossing" at 16:21 UTC and it was in our alerts file, matched to Wianamatta Regional Park, at 16:40 UTC, 19.5 minutes later. We have no trail in that park, so it could not be seen on a trail page. Ticked once a live alert has been seen on one of our trails in time)
- [x] Explore and trail page items moved from M2: ratings and the "highest rated" and "most reviewed" sorts, rating on cards and the rating filter, reviews and the AI review summary, save to a list, report a problem, community condition reports and community descriptions (all built 2 Dec 2026, M3 plans 6 to 12; ticked once merged and live. 9 Dec 2026: all merged and live, with AI checks and the weekly summary job on Cloudflare Workers AI; The last gap, water reports not marked on the map's water points, closed on 10 Dec 2026 (PR #55). The trail page's first-load JS, 11 kB over budget at the end of M3, is back under it at 188.6 kB since 3 Dec, see docs/perf)

**M4 Record and navigate**

- [ ] A 3-hour screen-on recording has no gaps; killing the app mid-hike loses no points
- [ ] Off-route alert fires within 30 m of leaving the trail
- [ ] Gaps are detected, shown and repairable
- [ ] Explore and trail page items moved from M2: personal time estimate from your pace, start navigation, FIT export, popular times, community heatmap
- [ ] Trail accuracy from recordings (moved from M1, 27 Nov 2026): for at least 20 trails with recordings that follow the whole route, the trail's length is within 2% and its climb within 10% of the recorded track (climb judged on barometric recordings only). Trails that miss are flagged for review, and recordings stay private: only the comparison is stored

**M5 Offline and install**

- [ ] A trail downloaded at home opens, navigates and records in flight mode on iPhone and Android (part 1 of M5, downloading a trail, built 31 Dec 2026 and tested in a browser with no signal; the checks on a real iPhone and an Android phone are still open. Part 2 is map areas, part 3 notifications)
- [ ] Reviews and reports made offline sync once, without duplicates, when back online
- [ ] Push works on an installed iPhone app and on Android
- [ ] Explore and trail page items moved from M2: download for offline, on result cards and on the trail page (built 31 Dec 2026; on cards the heart is the download. Ticked with the phone checks)

**M6 Plan and social**

- [ ] Route builder snaps to trails, shows live stats and exports GPX that opens in other apps
- [ ] Popular times and heatmaps only show when enough people contributed
- [ ] For you explains why each item was recommended
- [ ] Explore and trail page items moved from M2: customise route

**M7 Safety and polish**

- [ ] Overdue alert reaches a contact even with the hiker's phone off
- [ ] Explore and trail page items moved from M2: the shade filter, once tree cover data exists to revisit it with (no source data in M2)
- [ ] External WCAG 2.2 AA audit passed; screen reader walkthrough of every main flow
- [ ] OSM edits upload through the user's own OSM account; ODbL dump and public API are live
- [ ] (If using the Pi) The Pi runs the conditions job; unplugging it hands over to Railway within 45 minutes, and plugging it back in hands it back; both show on /status

**M8 Beta and public launch**

- [ ] Native wrapper (if approved) records with the screen locked
- [ ] Closed beta of at least 50 hikers for 4 weeks; no critical bugs open
- [ ] Launch checklist done: terms, privacy policy, attributions, status page, backups tested

## Hosting, costs, operations

Before launch, the goal is a few dollars a month (see Decisions > Running costs): only the services the current milestone needs. Expect roughly US$100 to $200 a month at public launch for Australia-first coverage, with no per-user fees. These are estimates from published unit prices, not quotes. Map tiles are the main thing that can get expensive, so they go on storage with free egress behind a CDN.

**Where things run**

| Part | Where | Rough monthly cost (USD) |
| --- | --- | --- |
| Railway Pro plan (includes $20 of usage) | [Railway](https://docs.railway.com/pricing/plans) | $20 |
| Postgres + PostGIS (2 GB RAM) | Railway | $25 to $40 |
| Web app, API and background worker (about 1 GB each) | Railway | $30 to $50 |
| Redis for queues and caching | Railway | $5 to $10 |
| Photon place search (Australia extract) | Railway | $15 to $25 |
| BRouter route planning (Australia) | Railway | $10 to $20 |
| Map, terrain and photo files (tens of GB) | [Cloudflare R2](https://developers.cloudflare.com/r2/pricing/) behind Cloudflare's CDN; no egress fees | $0 to $10 |
| Weather | [Open-Meteo](https://open-meteo.com/en/pricing) paid Standard plan (1M calls a month, commercial use allowed) or self-hosted | Price shown at checkout; self-hosting costs a small server |
| Conditions worker (alerts and fire danger, three times an hour; added 30 Nov 2026, every 30 minutes until 11 Dec 2026) | Railway cron service | Well under $0.10: about 10 seconds of a small container three times an hour. R2 writes stay inside the free tier and Sentry is on its free plan |
| Review summaries (weekly) and the nightly sweep (added 2 Dec 2026) | Two Railway cron services from the API image | Well under $0.10 together: a few seconds a night and a minute a week. The summaries' AI calls count toward the US$5 monthly cap |
| Email (magic links, alerts) | Resend | Free tier at first |
| Error tracking | Sentry | Free tier at first |

Unit prices used: Railway RAM about $10 per GB-month, CPU about $20 per vCPU-month, egress $0.05 per GB ([Railway docs](https://docs.railway.com/pricing)); R2 storage $0.015 per GB-month, reads $0.36 per million after 10 million free, egress free.

**Scaling notes**

- Going global means planet-wide tiles (about 120 GB for the Protomaps basemap), a planet Photon index (about 95 GB of disk) and bigger routing graphs. Plan for a dedicated server for Photon and routing at that point.
- Weather is cached per grid cell for an hour, so calls grow with how many places people look at, not how many people.
- Heavy jobs (tile builds, OSM imports, elevation processing) run on a schedule as worker jobs, not in the web app.

**Funding (to keep it free)**

Donations through Open Collective or GitHub Sponsors, grants (for example NLnet, which has funded Mapterhorn and Panoramax), and partnerships with parks and councils who want to publish their trails. No ads and no paywall. See Open questions.

**Raspberry Pi conditions worker (optional, decided 20 Nov 2026)**

Your Raspberry Pi 3 B+ (1 GB RAM) runs one job: the conditions worker. The rest of the app stays on Railway. If the Pi goes offline, Railway takes over automatically, so hikers never see stale safety information.

- **What it does:** polls fire danger and total fire bans (NSW RFS, ACT ESA), park alerts (NSW NPWS) and weather for every grid cell with trails, every 15 to 30 minutes. It then sends the results to the API.
- **How it connects:** outbound only. It posts to an authenticated `/ingest/conditions` endpoint using a device token. It never touches Postgres directly and opens no ports on your home network.
- **Same code as Railway:** the worker app runs with `WORKER_ROLES=conditions`. Its Docker image is built for both arm64 (Pi) and amd64 (Railway) and published to GitHub's container registry. The Pi updates itself automatically when a new image is published.
- **Automatic failover:** the Pi sends a heartbeat with every run. If the API hasn't heard from it in 45 minutes, the Railway worker starts running the conditions job itself, and stops once the Pi is back. Every switch is logged.
- **Public status page:** `/status` in the app shows uptime, the last successful run for each feed, how fresh the data is, which machine is running the job, and the failover history.
- **Pi setup:** Raspberry Pi OS Lite (64-bit), Docker, a high-endurance SD card, log2ram to reduce SD card wear, and a good 2.5 A power supply. Memory budget: under 300 MB.
- **When it's built:** the worker is written to run on either machine from M1. Setting up the Pi happens after M3, once official alerts are live. Pi setup and failover tests are added to the M7 checks.
- **Portfolio story:** real numbers from the status page, such as uptime, data freshness, failovers handled and monthly cost.

**Operations**

- Environments: preview per pull request, staging and production.
- Backups: daily Postgres snapshots kept for 30 days, plus point-in-time recovery; restore tested monthly.
- Monitoring: Sentry for errors, uptime checks on the API, tiles and feeds, and alerts when an official feed stops updating.
- Data refresh: OSM changes daily, alerts every 30 minutes, fire danger every 30 minutes, tiles weekly, terrain when Mapterhorn releases.
- Status page and a public changelog.

## Risks and open questions

**Risks**

| Risk | Impact | Mitigation |
| --- | --- | --- |
| No background GPS in a PWA | Recordings have gaps if the screen locks | Screen-on recording, gap repair, import, and the native wrapper |
| Few trails or reviews at launch (empty-room problem) | App feels empty | Seed from OSM routes, Wikimedia photos and generated stats; launch region by region; recruit clubs and park groups first |
| Wrong or dangerous community info | Someone gets hurt | Trust levels, expiring reports, official alerts on top, clear warnings |
| Free shared services change terms or vanish | Features break | Self-host the heavy parts; keep each data source behind an adapter with a fallback |
| Running costs grow with no revenue | Project stalls | Region-first rollout, CDN caching, grants and donations from day one |
| iPhone users never install the app | No offline maps or push for them | Install guide at the moment it matters; core browsing works without installing |
| Licensing mistakes (ODbL, photo rights) | Takedowns or legal claims | Publish the ODbL database dump, keep licence on every photo, follow the attribution checklist |
| Building "everything" at once | Slow, buggy launch | Every feature ships before launch, but built in the milestone order, each tested before the next |

**Decisions made (20 Nov 2026)**

| Question | Decision |
| --- | --- |
| Native wrapper for background GPS | Yes. Build web-first, add a Capacitor app-store version in M8. Keep recording code behind one interface so native GPS can plug in. |
| Launch region | ACT and NSW first, then the rest of Australia, then global |
| Code licence | AGPL-3.0, public repo |
| Activities | All 20 AllTrails activities at launch (see Activities) |
| Sign-in (changed 25 Nov 2026) | Passkeys, email magic link and Google. Sign in with Apple waits for M8: it needs the US$99-a-year Apple Developer Program even on the web, and M8 needs that account anyway for the iPhone app. Until M8, "works on iPhone and Android" means in the phone's browser and as an installed PWA, not an app-store app. |
| Name and domain (25 Nov 2026) | Trailaroo, trailaroo.com. "Open Trails" was taken. Short, one word, says "trail" and nods to the Australian launch; the .com was free when checked on 24 Nov 2026. Still one config value (APP_NAME). Domain registered 25 Nov 2026. Before launch: check IP Australia for trademarks. |
| Look (25 Nov 2026) | "Golden hour", chosen from three directions in the design sprint (docs/mockups/directions/). Photo-led and warm: Fraunces for headlines, Public Sans for text, deep eucalypt green actions and wattle gold highlights, big rounded photo cards, cover-style trail pages, a first-visit home that explains the app. Trails without a photo get a drawn cover (the route on a eucalypt gradient). Replaces the Eucalyptus look of 23 Nov 2026. Follows the system light or dark setting. |
| Running costs (25 Nov 2026) | Keep them as close to zero as possible until launch: this is a community project with no budget. Run the fewest services that the current milestone needs; add heavy ones (Photon, BRouter, Redis, a separate worker) only in the milestone that uses them. Preview deploys sleep when idle or are turned off. Free tiers first. Anyone adding a paid service or an always-on process states its monthly cost in the PR. Railway stays in the VextoApps workspace, whose Pro plan is already paid, so Trailaroo adds usage, not a new subscription. |
| Trails with gaps in the map data (27 Nov 2026) | When a route is mapped in pieces, we only show the mapped length. If joining the pieces would take more than 10% of that length, the trail is left out rather than shown with a length that's too short. A piece that meets another at a junction counts as joined. On 27 Nov this left out 8 of 383 trails, including Bundian Way and Bondi to Manly. Each nightly rebuild lists them, and a trail comes back once mappers close the gaps in OpenStreetMap. |
| Place search (27 Nov 2026) | A built-in place list, not Photon, for M2. The nightly data job extracts named places, parks, peaks, lakes, waterfalls and lookouts for the active region into a static file the browser loads the first time search is used and searches locally. $0, no third-party calls, works offline once loaded. No street addresses. Photon stays the plan for Australia-wide or global. |
| Wildflowers and wildlife filters (29 Nov 2026) | OpenStreetMap has no evidence for either, so no trail carries these tags yet and the Explore chips would match nothing. Hide them until community tags arrive in M3, rather than guess. |
| Fuzzy search (29 Nov 2026) | Hand-written ranking in `packages/core/src/search.ts`, not a library. It adds about 2 KB, runs on the device against our own place list, and ranks exactly as the design asks (exact, prefix, word start, close spelling, then distance). |
| Search this area (29 Nov 2026) | The list follows the map only after the person taps "Search this area" (it then shows trails starting inside the view, with a chip to undo it). A list that changed while panning would jump under the reader. |
| Trail accuracy check (27 Nov 2026) | Moved from M1 to M4. Our length is the mapped OpenStreetMap route itself and climb was checked against known summits, so M1 stands on those. Proving 2% length and 10% climb needs real GPS tracks of whole trails; asking one maintainer to walk 20 trails is a poor use of effort when M4's recording will supply many tracks from real hikes. |
| Weather proxy (30 Nov 2026) | The web server fetches Open-Meteo per 0.1° cell of trail starts only, in-memory cache for an hour, stale copy up to 6 hours on failure; at most 2,784 calls a day while Open-Meteo answers, inside the free tier. After an upstream failure each requested cell waits 10 minutes before asking again, so up to 144 calls a day per cell. Worst case, all 116 cells requested all day through a full-day outage is 16,704 calls, which would pass the free tier's 10,000 a day; that needs a sustained, site-wide outage with traffic on every cell, so the free tier is not guaranteed. |
| Trail-page strings (30 Nov 2026) | A second catalogue that only server code and lazy chunks import, to protect the first-load budget. |
| First-load budget unit (30 Nov 2026) | "200 KB" means 200 kB, which is 200,000 bytes of gzip transfer, measured the way the baseline doc says (Lighthouse, mobile) with the real MapLibre chunk subtracted. The earlier "195 KB" figures were KiB (1,024 bytes); main measured 200.8 kB before plan 4 started, so the trail page was already at the limit. |
| Zod in the browser (30 Nov 2026) | Client code imports `@trailaroo/core/client`, which has no Zod and adds `zod/mini` for the few client-side boundaries; full Zod loads only in lazy chunks. A guard test (`packages/core/test/client-imports.test.ts`) enforces it. `zod/mini` costs about 23 kB gzip under Turbopack. Hand-written guards would save about 17 kB more but would break "Zod at every boundary", so `zod/mini` was chosen. |
| Rain in the last 72 hours (30 Nov 2026) | Shown as "not known" when more than 6 of the 72 hours are missing, rather than a total that looks complete. |
| Alerts feed: NPWS JSON (30 Nov 2026) | We read NPWS's JSON feed instead of the RSS one, because the RSS feed's newest item was 20 Oct 2026 and looked frozen. The maintainer approved this; the permission request to NPWS mentions the JSON use. |
| Headline-only NPWS text (30 Nov 2026) | Until NPWS gives permission to republish, we show type, headline, times and a link back, not the full text. |
| Park fire bans last (30 Nov 2026) | They are shown after every other alert, and quieter, because they say little about a particular trail. |
| Missed-run alerting (30 Nov 2026) | A Sentry cron monitor (every plan includes one, so the free plan is enough). The worker creates it on its first check-in. |
| Alerts file read through our server (30 Nov 2026) | The app fetches `/conditions/alerts.json` from its own server, not the CDN, so offline caching works and tests can stand in for the feed. 60-second cache. |
| First-load JS after plan 5 (30 Nov 2026) | Trail page 197.7 kB (+6.0 kB, because the safety block sits above the fold and loads at once) and Explore 190.0 kB (+4.3 kB), both under 200 kB. Headroom left: 2.3 kB on trail pages, 10.0 kB on Explore. alerts.json is about 220 KB (44 KB gzipped) and is fetched after first paint, not part of first-load JS. See docs/perf/2026-11-28-m2-baseline.md. |
| Flyover and photo tour (1 Dec 2026) | They load on tap, not with the page: the flyover code is about 3.4 kB raw (1.7 kB gzip) and stays out of first load. With reduced motion on, the flyover is a still 3D view of the route and the photo tour jumps instead of flying. The photo tour needs 2+ photos. The flyover is hidden offline, and under 480 px its controls sit below the map. A drag, pinch, wheel or key on the map pauses it. |
| Hillshade and 3D terrain share one source (1 Dec 2026) | MapLibre logs a warning that the hillshade and 3D terrain layers share one raster-dem source. Accepted: it means one set of terrain tile downloads. |
| First-load JS after plan 6 (1 Dec 2026) | Trail page 198.4 kB, up from 198.3 kB (median of 3 runs, MapLibre chunk subtracted), under 200 kB with 1.6 kB headroom. The flyover and photo tour code loads on tap. See docs/perf/2026-11-28-m2-baseline.md. |
| Steepest-stretch wording (30 Nov 2026) | The sentence says the trail "is up to" that grade, not "climbs", because the steepest stretch can be a descent. |
| AI checks on community posts (2 Dec 2026) | Claude Haiku screens new review text and photos for spam, abuse and unsafe images, and suggests alt text the uploader can edit. Hard cap of US$5 a month, tracked in the database. With no key, or once the cap is reached, posts from people below Member level wait for a moderator, and nothing is published without a check. The same key runs the weekly review summaries. Chosen by the maintainer over a $0 rules-only option. The provider changed on 5 Dec 2026, see below. |
| AI provider (5 Dec 2026) | Cloudflare Workers AI (Llama 4 Scout, one call per post or summary) instead of Claude Haiku until the app has traction: its free tier (10,000 neurons a day, roughly 60 to 200 photo checks or 500 text checks) costs $0, and over the limit calls fail on the free plan, so the post waits for a moderator as with any AI failure. Same prompt, reasons and citation check as before. Weaker at spotting unsafe photos than Haiku: Workers AI has no image safety model, so a general vision model does it. Claude stays an option (`ANTHROPIC_API_KEY`); setting both providers is refused at start. The US$5 cap counts calls at Workers Paid prices, so it still applies if the account moves to the paid plan. |
| API placement (2 Dec 2026) | The Hono API is its own Railway service. The web app reaches it through same-origin rewrites (`/api/*`, `/v1/*`), so sign-in cookies stay first-party and passkeys are bound to the site, including in the installed app. About US$3–6 a month for Postgres and the API together while idle. |
| Sign-in email (2 Dec 2026) | The sign-in email carries both a magic link and a 6-digit code. On an iPhone, a link from Mail opens in Safari, which doesn't share cookies with the installed app, so the code is how people sign in to the installed app. |
| Trails in Postgres (2 Dec 2026) | The nightly pipeline still opens reviewed PRs to `trails.json`; every API deploy imports it into Postgres by OSM id. The import owns OSM fields only. Community edits live in a separate column that re-imports never touch, and trails that leave OSM are marked closed, not deleted, so their reviews stay. |
| Where the M3 jobs run (2 Dec 2026) | The weekly review summaries and the nightly sweep run as Railway cron services from the API image (`node dist/jobs.js summaries` or `sweeps`), not the worker image. They need the database, the photo store and the AI cap, which the API already has; the conditions worker stays small for the Raspberry Pi. |
| Community "closed" reports (2 Dec 2026) | Shown to everyone at once, marked "unconfirmed" and "community report, not official", always below official alerts, until a Trusted user or a Steward confirms or clears it. Warning early is safer than warning late. |
| M3 and M6 split (2 Dec 2026) | M3 ships private, link-shared and public lists; collaborative lists, following lists and users, likes and comments ship with M6 "Plan and social". Account deletion and data export ship in M3, with accounts. |
| Web build and the API (2 Dec 2026) | Railway builds can't reach private services, so `pnpm build` starts a throwaway API on in-memory PGlite filled from the repo's trails.json, prerenders every page from it, then stops it. The running site revalidates home, Explore, trail pages and their downloads from the real API (`API_URL`) every 5 minutes, and keeps serving the last good copy while the API is down (e2e `api-outage.spec.ts`). A trail added after a deploy renders on its first visit. |
| FIT library (16 Dec 2026) | `@markw65/fit-file-writer` (MIT), not Garmin's `@garmin/fitsdk`, whose licence is non-sublicensable and for internal business purposes only, which doesn't fit an AGPL public repo. |
| Recordings on the phone (16 Dec 2026) | They have their own IndexedDB database, `trailaroo-rec`, apart from the outbox's `trailaroo`, because two Dexie instances that declare different versions of one database block each other. |
| Track points (16 Dec 2026) | Each point carries the phone's own sequence number and the server's key is `(activity_id, seq)`, so a chunk sent twice, or cut differently the second time, never stores a point twice. |
| Track geometry (16 Dec 2026) | `MultiLineStringZ`, not `LineStringZ`: one piece per stretch between manual pauses and unrepaired gaps, so an unrepaired gap is never drawn or counted as a straight line. A repaired gap joins the pieces. |
| Time of a GPS fix (16 Dec 2026) | The phone's clock when the browser hands the fix over, not the time the browser puts on it, so an old cached fix can't be filed in the past. |
| Testing GPS (16 Dec 2026) | Browser tests use Playwright's own location and clock, so they run the real browser GPS code. `/record?gps=replay` walks a track in the dev server only and isn't in production builds. |
| Horse riding (16 Dec 2026) | It records like a bike: auto-pause below 3 km/h, speed as the main number, off-route alerts on. It was the one activity missing from the recording presets. |
| Choosing a trail to follow (16 Dec 2026) | "Start this trail" on the trail page opens `/record?trail=<slug>` and keeps the trail on the phone, so it works without signal however the link is opened. The last three stay, so picking another in a second tab doesn't lose the first. The record screen links to Explore instead of having its own picker. |
| Waypoints (16 Dec 2026) | A list (`waypoints` jsonb) on the activity, sent when the hike is finished, because nothing needs to look them up one by one. |
| Downloads of a recording (16 Dec 2026) | `/v1/activities/{id}/gpx` and `/v1/activities/{id}/fit`, because Hono can't cleanly match a `.gpx` ending after an id. |
| Deleting a recording (16 Dec 2026) | Its points, track, position, stats, name, note, pauses, gaps and waypoints go at once, and so do those of every hike when an account is deleted. An emptied row stays (id, owner, activity, trail, start and end times, deleted date), so a late upload from the phone is refused with a 410 instead of bringing the hike back. |
| Hike summary (16 Dec 2026) | After Finish it's a state of the record screen, not a new page, so finishing without signal still shows it. The logbook opens a hike at `/activities?id=<id>`, one page saved on the phone for every hike, so that works without signal too. |
| Opening a saved hike (23 Dec 2026) | It opens from the phone's copy when there is one, so it's quick and works without signal. For now that copy isn't refreshed from the account when online, so a change made on another device doesn't show. |
| When off-route alerts start (23 Dec 2026) | Only once you've been on the trail, so a car park or the walk in doesn't set them off. One GPS fix accurate to 20 m and within 25 m of the trail is enough; weaker fixes (up to 50 m) must stay within 25 m of it until you're 100 m, in a straight line, from the first of them, and that starts again after a fix further away, a pause or a gap. |
| When off-route alerts fire (23 Dec 2026) | After two GPS fixes in a row more than 25 m from the trail. A weak fix (over 20 m) counts only when it's further off than its accuracy can explain (distance less accuracy over 25 m), and one worse than 50 m, as from phone masts, never counts; before, someone could be 120 m off with weak GPS and never be told. While auto-paused nothing changes, so drift while resting doesn't set them off again and again. Whenever a wrong turn might not raise an alert (not on the trail yet, no GPS since the page was reloaded or the signal was lost, location blocked, the phone full or not saving, weak GPS, resting, paused, switched off), the panel and the pocket screen say why. |
| Following a trail whose map is in separate pieces (23 Dec 2026) | On some trails one piece ends more than 100 m from where the next one starts, so the distance along the lines isn't the distance along the trail: there's no distance done, to go, time to go or sunset, and the panel says why. The way back and the emergency screen still work. It was 65 of 375 trails. They weren't stored out of order, as first written here: no order of the whole pieces fixes any of them, because side trips and access paths leave from partway along another piece. So the data pipeline now cuts pieces at junctions and, where one walk covers every stretch once with no break over 100 m, stores that walk, starting at the end nearest the old start pin, or at the dead end if only one end is one (where the path to a loop begins). The start pin moves to that end only on a one-way trail. A loop keeps the pin where OSM's route begins, mostly a car park or sign (28 Dec 2026): its dead end can be a lookout, and directions go to the pin. Storing one walk fixes 21 and leaves 44 (measured on the 24 Nov 2026 map; live from the first data refresh after the change): 36 with side branches no single walk can cover, stored as before, and 8 with real gaps (13 in all). Some of these loops finish up to 400 m from where they start, so the straight line between the two is counted in how far back the start is and in getting back before sunset. |
| Loops that finish away from their start (24 Dec 2026) | A trail counts as a loop even when its finish isn't back at its start: over 100 m away on about 60 trails, and 1.5 km on one. That last stretch isn't mapped, so it isn't in the distance to go. The sunset check adds it as a straight line while it's still ahead. When the shorter way back to the start crosses more than 100 m of it, the emergency screen gives the straight-line distance and bearing, not a distance "along the trail". |
| The sunset line after the walk (24 Dec 2026) | It stays until people have been within 50 m of where the recording started (the place "Back to start" points to), and doesn't come back on the way to the car. Someone who had turned back and then carries on along the trail past where they joined it is walking to its other end, so what's left and the sunset line show again. Round a loop whose finish isn't there, the way back isn't on the trail's map, so it's measured in a straight line and it says "could", "up to" and "at least". At the far end of a one-way trail the app can't tell whether they're walking back or being picked up, so it gives the way back to where they joined the trail and says "if you walk back"; that goes once they're over 50 m from the trail. |
| Off-route alerts at a break in the map (23 Dec 2026, changed 24 and 27 Dec) | At a gap in the map the right way looks like a wrong turn, so the alert is held there and the screen says so. Most breaks between one stored piece and the next aren't gaps: a side branch starts or finishes there, and nothing is missing. So it's held only when you were last on the trail within 50 m of an end that borders a real gap. That is where a piece, or a group of pieces joined to each other, is more than 50 m from all the rest, measured from the pieces' ends (pieces that cross, or pass within 10 m of each other, count as joined): at the nearest end on each side, and at both ends of a stored break between two groups. It's also held at a stored break of 50 to 100 m when neither end is within 25 m of another piece, because walking straight over it would set the alert off. It's never held at an end that another piece passes within 25 m of (the trail carries on there). It's held until you're back on a mapped piece, or further from that end than the gap is wide plus 100 m, and never beyond 600 m. This cut the trail where leaving it is told late from 10.1 km on 76 trails to 2.5 km on 16 (1 Dec 2026 map data), with no hold lost at a gap between groups. The costs: a wrong turn at a gap is still told late, by up to 600 m; a path of over 100 m missing between two pieces that also join somewhere else can't be told from two dead ends, so walking it raises an alert; and an alert can still come wrongly on the way over a real gap, when it's wider than 600 m, passes within 25 m of another part of the trail, or starts partway along a piece (6 of 34 straight crossings: 17 gaps, both ways). |
| Trail start in an emergency (23 Dec 2026) | The emergency screen says "Trail start" and how far it is, not "Nearest road access", because we don't know that a road is there. Along the trail and in a straight line are both measured to the same point, which on at least 16 trails isn't where the line begins. |
| Bearings are from true north (23 Dec 2026) | Maps use true north and a phone's compass points to magnetic north, so the compass reading is corrected by one figure for the region (12.7° east for ACT and NSW, from Geoscience Australia, in `packages/core/src/regions.ts`). It's within about 1.5° for most trails and about 4° out in the far west. Bearings on screen say "from true north". |
| Direction on a followed trail (23 Dec 2026) | Progress counts in the direction you walk, because people start at the far end, go round loops the other way and turn back early. It's hidden until the direction is clear, rather than guessed. |
| Filling a gap along the trail (23 Dec 2026) | It takes the shortest route along the trail and isn't offered across a break of more than 100 m, so it can count too little (a lap or a longer way round) but shouldn't invent distance. The server works out the figure itself and never takes the phone's, and the summary then shows the server's figure. For a hike that's only in the account, each choice is sent on its own (`gapRepairs`) and applied to the gaps as they are when it arrives, so choices made on two phones, or while offline, don't undo each other. |
| Gaps in GPX and FIT files (23 Dec 2026) | GPX starts a new piece at pauses and open gaps, and at gaps filled along the trail, because the fill has no recorded points and joining the ends would draw a line across country. FIT files still draw straight across gaps and pauses. |
| Downloading a trail (31 Dec 2026) | Saving a trail or starting it downloads it, which can be turned off. It isn't downloaded with Data Saver on, and in an iPhone browser saving doesn't download it, because the installed app wouldn't have the copy. On result cards the heart is the download, so there's no second button. There's no `downloads` table on the server: the map file's version tag tells the phone when its map is out of date, so the server keeps no list of what's on someone's phone. The design is docs/superpowers/specs/2026-12-29-m5-trail-downloads-design.md. |

**Still open (sensible defaults so building isn't blocked)**

1. **Who runs it.** Default: you personally for now; revisit a nonprofit before applying for grants or launching publicly. This decides whether Open-Meteo's free tier or a paid plan applies.
2. **Partners.** Default: approach ACT Parks, NSW NPWS and local walking and MTB clubs during M7 for the closed beta.

## Claude Code handoff

To start: create an empty GitHub repo, export this doc as Markdown into `docs/SPEC.md`, add the `CLAUDE.md` below at the repo root, then run the prompts in order, one milestone per session or pull request.

### Starter CLAUDE.md

```markdown
# Trailaroo

Free, open, community-driven trail app (AllTrails alternative). Installable PWA, with a Capacitor app-store wrapper added in M8.
The full product spec is docs/SPEC.md. Read the relevant section before starting any task. Decisions are in SPEC > Risks and open questions > Decisions made.

## Decisions (do not change without asking)
- Licence: AGPL-3.0, public repo. Data: ODbL dump of the trail database; community text CC BY-SA.
- Launch region: ACT + NSW first, then Australia, then global. Region list is config, not code.
- Activities: all 20 AllTrails activities, grouped into 6 families (SPEC > Activities). Difficulty, routing and recording presets are per family.
- Background GPS: web records screen-on only. Keep all GPS access behind one LocationSource interface so a native Capacitor source can plug in at M8.
- App name is one config value (APP_NAME); never hard-code it.
- Conditions worker must run on Railway (amd64) or a Raspberry Pi 3 B+ (arm64, 1 GB RAM): WORKER_ROLES env var, outbound-only ingest via device token, heartbeat with 45-minute Railway failover, under 300 MB RAM (SPEC > Hosting > Raspberry Pi conditions worker).

## Non-negotiables
- Every feature is free. Never add paywalls, upsells or ad trackers.
- Offline-first: anything used on the trail must work in flight mode.
- Privacy by default: recordings private, privacy zones, no third-party analytics.
- Accessibility: WCAG 2.2 AA. Every map view has a list or text version.
- Never call tile.openstreetmap.org, public Overpass or public Nominatim from the app. Use our own services.
- Attribute every data source wherever data is shown (SPEC > Open data sources).
- Safety info (closures, fire danger, alerts) is never hidden, cached past its expiry, or shown without its source and time.

## Stack
- Monorepo: pnpm + Turborepo. apps/web, apps/api, apps/worker, packages/db, packages/core, packages/ui, infra/pipelines.
- Web: Next.js (App Router) + TypeScript (strict) + Tailwind + Radix-based components; MapLibre GL JS + PMTiles; Serwist service worker; Dexie (IndexedDB); TanStack Query.
- API: Hono on Node, Zod schemas, OpenAPI generated; public read API.
- DB: Postgres 16 + PostGIS; Drizzle ORM and migrations; UUIDv7 ids.
- Jobs: BullMQ on Redis (imports, stats, tiles, feeds, notifications, overdue alerts).
- Auth: Better Auth (passkeys, email magic link, Google; Apple in M8).
- Storage: Cloudflare R2 (PMTiles, terrain, photos) behind CDN.
- Self-hosted services: Photon (place search), BRouter (routing, one profile per activity family).
- Hosting: Railway (web, api, worker, Postgres, Redis, Photon, BRouter).
- Errors: Sentry. Email: Resend. Analytics: cookieless, first-party: Lighthouse (lighthouse.vexto.app, apps/web/lib/lighthouse.ts).

## Conventions
- TypeScript strict; no `any`. Zod at every boundary.
- Every client write goes through the offline outbox with an idempotency key.
- Geometry in EPSG:4326; distances in metres; times in seconds; format at the edge. Units and locale from user settings (en-AU default).
- All user-facing strings through i18n.
- Secrets only in env vars; keep .env.example current; never commit .env.
- Tests: Vitest for logic, Playwright for flows (including an offline flow and a recording flow with mocked GPS), axe checks in CI.
- Performance budget: under 200 KB JS on first load excluding MapLibre; Lighthouse 95+.
- One milestone at a time, small PRs. Use plan mode before each milestone. Tick the acceptance checks in docs/SPEC.md when done; record any changed decision in SPEC.

## Commands
- pnpm dev / pnpm test / pnpm lint / pnpm typecheck / pnpm e2e
- pnpm db:migrate / pnpm db:seed (loads ACT sample data)
```

### First prompts, in order

1. **Design first (plan mode):** "Read CLAUDE.md and docs/SPEC.md, especially Design system, Activities and Feature inventory. Create clickable HTML mock-ups in docs/mockups/ for Explore, Trail page, Record, Saved, Activity and Profile, mobile and desktop, dark and light. Don't write app code yet." Review and adjust until you like the look.
2. **M0:** "Plan M0 from docs/SPEC.md > Build order, then build it: the smallest monorepo that puts real ACT trails live on the domain as a list, map and trail pages matching the mock-ups, installable with an offline shell, with CI (lint, typecheck, tests, axe). Stop when the M0 acceptance checks pass and tick them in SPEC."
3. **M1:** "Plan and build M1 for the ACT and NSW from SPEC > Acceptance checks: more trails from OSM walking and MTB route relations, stats from Mapterhorn terrain, CAPAD parks, self-hosted map fonts, Explore filters, PMTiles on R2, and a nightly GitHub Action that rebuilds the trail file. Keep trail data as a built file; Postgres arrives in M3."
4. **M2 to M8:** one milestone per session, same pattern: "Plan M\<n> from SPEC, build it, run its acceptance checks, tick them in SPEC." Test each gate yourself on a real phone before moving on.

### Before writing code

Ask Claude Code to produce mock-ups of the main screens and agree the look (see Design system). Answer the Open questions above, especially the native wrapper and launch region, because they change M4 and M1.

## Accounts and keys to set up

Claude Code can write all the code, but these accounts need you. Set up the M0 rows before the first session; the rest when that milestone starts.

| Account or key | Used for | Needed by | Cost |
| --- | --- | --- | --- |
| GitHub repo (public, AGPL-3.0) | Code, CI, pull request previews | M0 | Free |
| Railway (VextoApps workspace, Pro plan already paid) | Web and Postgres first; API, worker, Redis, Photon and BRouter as milestones need them | M0 | No new subscription; usage counts against the plan's included $20 |
| Domain name (trailaroo.com, registered) | App URL, email sending, passkeys | M0 | Done |
| Resend | Magic-link and alert emails | M0 | Free tier |
| Sentry | Error tracking | M0 | Free tier |
| Google Cloud OAuth client | Sign in with Google | M0 | Free |
| Apple Developer Program | Sign in with Apple and the iPhone app | M8 | US$99/year |
| Cloudflare (R2 + CDN, DNS) | Map, terrain and photo files | M1 | Mostly free tier at first |
| Cloudflare Workers AI token (or an Anthropic API key) | Post checks, alt-text suggestions and review summaries | M3 | Free tier (Workers AI); Anthropic is pay per use |
| VAPID keys (generated, no account) | Web push | M5 | Free |
| Open-Meteo paid plan, or self-host | Weather at launch traffic | Before public launch | See Hosting |
| OpenStreetMap OAuth app | Users sending trail fixes back to OSM | M7 | Free |
| Google Play Console | Android app in M8 | M8 | US$25 once |
| Permission from NSW NPWS (and later other agencies) | Republishing park alerts | Before public launch | Free |

**Repo files to add on day one:** `CLAUDE.md` (above), `docs/SPEC.md` (this doc exported as Markdown), `LICENSE` (AGPL-3.0), `.env.example`, `CODE_OF_CONDUCT.md`, `CONTRIBUTING.md`, and `docs/ATTRIBUTION.md` listing every data source and its licence.

## Sources

- [What PWAs can do on iPhone, iOS guide (Sept 2026)](https://progressivewebapps.com/platforms/ios-safari/)
- [MobiLoud: Progressive Web Apps on iOS, 2026 guide](https://www.mobiloud.com/blog/progressive-web-apps-ios/)
- [Mozilla bug 784505: Chrome on Android stops location in the background](https://bugzilla.mozilla.org/show_bug.cgi?id=784505)
- [OSMF Licence and Legal FAQ](https://osmfoundation.org/wiki/Licence_and_Legal_FAQ)
- [OSM Tile Usage Policy](https://operations.osmfoundation.org/policies/tiles/)
- [Protomaps basemap downloads](https://docs.protomaps.com/basemaps/downloads)
- [OpenFreeMap](https://github.com/hyperknot/openfreemap)
- [Mapterhorn terrain (Protomaps blog)](https://protomaps.com/blog/mapterhorn-terrain/)
- [Open-Meteo pricing](https://open-meteo.com/en/pricing)
- [Photon geocoder](https://github.com/komoot/photon)
- [BRouter](https://wiki.openstreetmap.org/wiki/BRouter)
- [OSM hiking tagging (sac\_scale, trail\_visibility)](https://wiki.openstreetmap.org/wiki/Hiking)
- [CAPAD 2024 terrestrial (CC BY 4.0)](https://data.gov.au/data/dataset/erin-collaborative-australian-protected-areas-database-capad-2024-terrestrial-/resource/34fa7e50-5aba-45bd-ab91-3c1a391e0087)
- [NSW NPWS alerts subscription and RSS](https://www.nationalparks.nsw.gov.au/safety/alerts-subscribe)
- [NSW RFS data feeds](https://www.rfs.nsw.gov.au/news-and-media/stay-up-to-date/feeds)
- [Railway pricing plans](https://docs.railway.com/pricing/plans)
- [Cloudflare R2 pricing](https://developers.cloudflare.com/r2/pricing/)
- [AllTrails help: how to use filters (activity list)](https://support.alltrails.com/hc/en-gb/articles/37227964040852-How-to-use-filters-to-find-trails)
