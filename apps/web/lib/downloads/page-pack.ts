// A trail page kept on the phone with everything it needs to run: the app files of its own release, so it still opens
// after a new version of the app replaces them, and the map's lettering and icons. Runs in the page, from lazy chunks
// only; the service worker (app/sw.ts) reads these caches.
import { limited, sixAtOnce } from "./requests";

export const PAGES = "offline-pages-v1";
export const APP_FILES = "offline-app-v1";
export const MAP_ASSETS = "offline-map-v1";

/** The page and the installed app files aren't from the same release (or a release is landing now): try again later. */
export class ReleaseMismatch extends Error {
  override name = "ReleaseMismatch";
}
/** The server says there's no such trail. */
export class NotListed extends Error {
  override name = "NotListed";
}

type Kept = { urls: string[]; bytes: number };
/** Tells the service worker to pass the request straight to the network and keep no copy. */
export const DIRECT = { "X-Offline-Download": "1" };
const pagePath = (slug: string) => `/trails/${slug}`;

/** The trail's page as the server has it now. */
export async function fetchPage(slug: string, signal: AbortSignal): Promise<string> {
  const res = await fetch(pagePath(slug), { headers: DIRECT, cache: "no-store", signal });
  if (res.status === 404) throw new NotListed(slug);
  if (!res.ok) throw new Error(`HTTP ${res.status} for ${slug}`);
  return res.text();
}

/**
 * The app files that `html`'s own link and script tags name. The rest of a page has text that hikers wrote, on show and
 * again in Next.js's inline scripts, so nothing there counts. (In text and attributes React writes `<`, `>` and `"` as
 * entities, so outside those scripts a tag is a real one.)
 */
function filesNamed(html: string): string[] {
  const tags = html.replace(/(<script\b[^>]*>).*?<\/script>/gs, "$1").match(/<(?:link|script)\b[^>]*>/g) ?? [];
  return [...new Set(tags.flatMap((tag) => /\s(?:href|src)="(\/_next\/static\/[^"?#]+)/.exec(tag)?.[1] ?? []))];
}
/** A font's address, and nothing that could lead anywhere else. */
const FONT = /^\/_next\/static\/media\/(?!.*\.\.)[\w.-]+$/;
/** Every build has this file, under its own id. */
const BUILD = /^\/_next\/static\/([^/]+)\/_buildManifest\.js$/;

/** Copies the app files of the release `html` came from, all or none. */
export async function keepAppFiles(html: string, signal?: AbortSignal): Promise<Kept> {
  // Until the first install finishes, only some of the files are there.
  if (!(await navigator.serviceWorker.getRegistration())?.active) throw new ReleaseMismatch("the app is still installing");
  const name = (await caches.keys()).find((n) => n.includes("-precache-"));
  if (!name) throw new ReleaseMismatch("no app files on this phone");
  const precache = await caches.open(name);
  // By path: a key can also carry a revision.
  const installed = new Map((await precache.keys()).map((request) => [new URL(request.url).pathname, request]));

  // A new release adds its files beside the old ones, and once they're all there it clears the old ones away. So a
  // single build in the precache is a whole one, and it must be the page's: naming files that are all here isn't
  // enough, because the page loads others later.
  const builds = [...installed.keys()].flatMap((path) => BUILD.exec(path)?.[1] ?? []);
  const [build] = builds;
  if (!build || builds.length > 1 || !html.includes(build)) throw new ReleaseMismatch("the page is from another release");
  // The precache holds scripts and styles only, so fonts are all that may be missing from it.
  const fonts = filesNamed(html).filter((path) => !installed.has(path));
  if (!fonts.every((path) => FONT.test(path))) throw new ReleaseMismatch("the page names files that aren't installed");

  const kept = await caches.open(APP_FILES);
  const files = [...installed].filter(([path]) => path.startsWith("/_next/static/"));
  const copies = await Promise.all(
    files.map(async ([path, request]) => {
      const file = await precache.match(request, { ignoreVary: true });
      if (!file) throw new ReleaseMismatch("a release landed during the copy");
      return read(path, file);
    }),
  );
  const fetched = await sixAtOnce(fonts, (path) =>
    limited(signal, async (stop) => {
      const font = (await kept.match(path, { ignoreVary: true })) ?? (await fetch(path, { headers: DIRECT, signal: stop }));
      if (font.status === 404) throw new ReleaseMismatch("the page's font is gone");
      return read(path, font);
    }),
  );
  return store(APP_FILES, [...copies, ...fetched]);
}

const FONTS = ["Noto Sans Regular", "Noto Sans Medium", "Noto Sans Italic"];
const RANGES = ["0-255", "256-511", "512-767", "8192-8447"];
/** Everything in public/map that a map asks for, in both themes. */
export const MAP_FILES = [
  ...FONTS.flatMap((font) => RANGES.map((range) => `/map/fonts/${encodeURI(font)}/${range}.pbf`)),
  ...["light", "dark"].flatMap((theme) => ["", "@2x"].flatMap((size) => ["json", "png"].map((type) => `/map/sprites/${theme}${size}.${type}`))),
];

/** Keeps `url` for the map: the copy already there, or a new one. */
async function keepForMap(url: string, init: RequestInit, signal?: AbortSignal): Promise<Kept> {
  const kept = await caches.open(MAP_ASSETS);
  const file = await limited(signal, async (stop) => read(url, (await kept.match(url, { ignoreVary: true })) ?? (await fetch(url, { ...init, signal: stop }))));
  return store(MAP_ASSETS, [file]);
}
const together = (all: Kept[]): Kept => ({ urls: all.flatMap((k) => k.urls), bytes: all.reduce((sum, k) => sum + k.bytes, 0) });

/** Keeps the map's lettering and icons, each as it arrives, fetching only what isn't kept yet. */
export async function keepMapAssets(signal?: AbortSignal): Promise<Kept> {
  return together(await sixAtOnce(MAP_FILES, (path) => keepForMap(path, { headers: DIRECT }, signal)));
}

/** Keeps the photos that can be fetched. They're optional, so nothing here fails a download; only `signal` stops it. */
export async function keepPhotos(urls: string[], signal?: AbortSignal): Promise<Kept> {
  return together(
    await sixAtOnce(urls, (url) =>
      // "reload": a page shows photos without CORS, and the browser would hand that copy over here, then refuse it.
      keepForMap(url, { mode: "cors", cache: "reload" }, signal).catch((): Kept => {
        signal?.throwIfAborted();
        return { urls: [], bytes: 0 };
      }),
    ),
  );
}

export async function putPage(slug: string, html: string, savedAt: number): Promise<void> {
  const cache = await caches.open(PAGES);
  await cache.put(pagePath(slug), new Response(html, { headers: { "Content-Type": "text/html; charset=utf-8", "X-Saved-At": String(savedAt) } }));
}

/** When the kept page says it was saved: the `at` of the copy it belongs to. Undefined if there's no page. */
export async function savedAt(slug: string): Promise<number | undefined> {
  const page = await (await caches.open(PAGES)).match(pagePath(slug));
  return page && Number(page.headers.get("X-Saved-At"));
}

/** Everything kept now, as dropFiles takes it. */
export async function keptNow(): Promise<{ slugs: string[]; urls: string[] }> {
  const held = async (name: string) => (await (await caches.open(name)).keys()).map(({ url }) => (url.startsWith(`${location.origin}/`) ? url.slice(location.origin.length) : url));
  const [pages, app, map] = await Promise.all([held(PAGES), held(APP_FILES), held(MAP_ASSETS)]);
  return { slugs: pages.map((path) => path.slice(pagePath("").length)), urls: [...app, ...map] };
}

/** Deletes pages and files that no download uses any more; working out which is the caller's job. */
export async function dropFiles(unused: { slugs: string[]; urls: string[] }): Promise<void> {
  const drop = async (name: string, urls: string[]) => {
    const cache = await caches.open(name);
    await Promise.all(urls.map((url) => cache.delete(url, { ignoreVary: true })));
  };
  await Promise.all([drop(PAGES, unused.slugs.map(pagePath)), drop(APP_FILES, unused.urls), drop(MAP_ASSETS, unused.urls)]);
}

type Read = { url: string; response: Response; bytes: number };
/** Reads a file to the end, so nothing is stored until every byte has arrived. */
async function read(url: string, response: Response): Promise<Read> {
  if (!response.ok) throw new Error(`HTTP ${response.status} for ${url}`);
  return { url, bytes: (await response.clone().arrayBuffer()).byteLength, response };
}

/** Writes the files not already in the cache. If one can't be written (no room), takes back those that were. */
async function store(name: string, files: Read[]): Promise<Kept> {
  const cache = await caches.open(name);
  const before = new Set((await cache.keys()).map((request) => request.url));
  const added = files.filter((f) => !before.has(new URL(f.url, location.origin).href));
  const written: string[] = [];
  try {
    for (const f of added) {
      await cache.put(f.url, f.response);
      written.push(f.url);
    }
  } catch (error) {
    await Promise.all(written.map((url) => cache.delete(url, { ignoreVary: true })));
    throw error;
  }
  return { urls: files.map((f) => f.url), bytes: files.reduce((sum, f) => sum + f.bytes, 0) };
}
