// The tile server with a piece of our real map: everything within 500 m of the fixture trail. The rest of what a download
// asks for (it goes 5 km out, and starts at zoom 0) isn't in these files, which is a case of its own.
//
// Made with the pmtiles CLI from the files `pnpm data:tiles` builds. region.geojson is a MultiPolygon with a 500 m box
// around each point of the route. From zoom 8, the furthest out our maps go: with the rest they'd be over 2 MB.
//   pmtiles extract .data/tiles/basemap.pmtiles apps/web/e2e/map/basemap.pmtiles --region=region.geojson --minzoom=8
//   (and the same for terrain)
// Map data: © OpenStreetMap contributors (ODbL), Protomaps; terrain: Mapterhorn (https://mapterhorn.com/attribution).
import { readFileSync } from "node:fs";
import type { BrowserContext } from "@playwright/test";

const read = (file: string) => readFileSync(new URL(`./map/${file}.pmtiles`, import.meta.url));

/** `failAfter`: signal goes, for the whole phone, once this many more requests have been answered. `etag`: the files' version. */
type Options = { failAfter?: number; etag?: string };

/** Answers the map's requests. `requests` has the ones answered, each with its range. `set` changes how, from then on. */
export async function serveMap(context: BrowserContext, options: Options = {}): Promise<{ requests: string[]; set: (o: Options) => void }> {
  const archives: Record<string, Buffer> = { basemap: read("basemap"), terrain: read("terrain") };
  const requests: string[] = [];
  let etag = '"v1"';
  let left = Number.POSITIVE_INFINITY;
  let gone: Promise<void> | undefined; // once for each loss: six requests are asked at a time, and signal may be back before the last is refused
  const set = (o: Options) => {
    etag = o.etag ?? etag;
    left = o.failAfter ?? Number.POSITIVE_INFINITY;
    gone = undefined;
  };
  set(options);
  await context.route("https://tiles.trailaroo.com/**", async (route) => {
    const archive = archives[/\/(\w+)\.pmtiles$/.exec(route.request().url())?.[1] ?? ""];
    if (!archive) return route.fulfill({ status: 404 }); // a photo
    if (left <= 0) {
      gone ??= context.setOffline(true);
      await gone;
      return route.abort("internetdisconnected");
    }
    left--;
    const { range = "" } = route.request().headers();
    requests.push(`${route.request().url()} ${range}`);
    const [, from, to] = /bytes=(\d+)-(\d+)/.exec(range) ?? [];
    return route.fulfill({ status: 206, body: archive.subarray(Number(from), Number(to) + 1), headers: { "access-control-allow-origin": "*", "access-control-expose-headers": "ETag", etag } });
  });
  return { requests, set };
}
