import { readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { APP_FILES, dropFiles, fetchPage, keepAppFiles, keepMapAssets, keepPhotos, keptNow, MAP_ASSETS, MAP_FILES, NotListed, PAGES, putPage, ReleaseMismatch } from "./page-pack";

const ORIGIN = "https://app.example";
const full = (url: string) => new URL(url, ORIGIN).href;
const path = (url: string) => (url.startsWith(ORIGIN) ? url.slice(ORIGIN.length) : url);

/**
 * Cache Storage in memory: what the code under test calls, and no more. Writes fail once `room` runs out. Holds text,
 * not Responses: Node can lose a cloned body.
 */
class Store {
  files = new Map<string, { body: string; headers?: Headers }>();
  room = Number.POSITIVE_INFINITY;
  keys = async () => [...this.files.keys()].map((url) => new Request(url));
  match = async (key: string | Request) => {
    const file = this.files.get(typeof key === "string" ? full(key) : key.url);
    return file && new Response(file.body, { headers: file.headers });
  };
  put = async (key: string, response: Response) => {
    if (this.room-- <= 0) throw new DOMException("full", "QuotaExceededError");
    this.files.set(full(key), { body: await response.text(), headers: response.headers });
  };
  delete = async (key: string) => this.files.delete(full(key));
}
const stores = new Map<string, Store>();
const store = (name: string) => {
  const s = stores.get(name) ?? new Store();
  stores.set(name, s);
  return s;
};
const held = (name: string) => [...(stores.get(name)?.files.keys() ?? [])].map(path).sort();

const network = vi.fn<(url: string, init?: RequestInit) => Promise<Response>>();
let active: object | null;

const PRECACHE = "serwist-precache-v2-https://app.example/";
const CHUNK = "/_next/static/chunks/a1.js";
const STYLE = "/_next/static/chunks/b2.css";
const FONT = "/_next/static/media/serif-s.p.c3.woff2";
const manifestOf = (build: string) => `/_next/static/${build}/_buildManifest.js`;
/** A trail page of `build`, as Next.js writes one: the files it names, and the build's id in its data. */
const page = (build: string, ...files: string[]) =>
  `<!DOCTYPE html><html lang="en-AU"><head>${files.map((f) => `<link href="${f}"/>`).join("")}</head><body><script>self.__next_f.push([1,"{\\"b\\":\\"${build}\\"}"])</script></body></html>`;
/** The installed release, as Serwist keeps it: pages and plain files have a revision in their key. */
function install(...urls: string[]) {
  for (const url of urls) store(PRECACHE).files.set(full(url), { body: "12345" });
}

beforeEach(() => {
  stores.clear();
  network.mockReset().mockImplementation(async (url) => new Response(`body of ${url}`));
  active = {};
  vi.stubGlobal("caches", { open: async (name: string) => store(name), keys: async () => [...stores.keys()] });
  vi.stubGlobal("fetch", network);
  vi.stubGlobal("location", { origin: ORIGIN });
  vi.stubGlobal("navigator", { serviceWorker: { getRegistration: async () => ({ active }) } });
});

describe("keepAppFiles", () => {
  it("copies every app file of the installed release", async () => {
    install(CHUNK, STYLE, manifestOf("one"), "/explore?__WB_REVISION__=abc", "/icons.svg?__WB_REVISION__=def");
    const kept = await keepAppFiles(page("one", CHUNK));
    expect(kept.urls.sort()).toEqual([CHUNK, STYLE, manifestOf("one")].sort());
    expect(kept.bytes).toBe(15);
    expect(held(APP_FILES)).toEqual(kept.urls);
  });

  it("finds a file whose precache key has a revision", async () => {
    install(`${CHUNK}?__WB_REVISION__=abc`, manifestOf("one"));
    expect((await keepAppFiles(page("one", CHUNK))).urls).toContain(CHUNK);
  });

  it("refuses a page from another release", async () => {
    install(CHUNK, manifestOf("one"));
    await expect(keepAppFiles(page("one", CHUNK, "/_next/static/chunks/newer.js"))).rejects.toBeInstanceOf(ReleaseMismatch);
    expect(held(APP_FILES)).toEqual([]);
  });

  it("refuses a page from another release that happens to name only shared files", async () => {
    install(CHUNK, manifestOf("one")); // the files the other release loads later aren't here
    await expect(keepAppFiles(page("two", CHUNK))).rejects.toBeInstanceOf(ReleaseMismatch);
    expect(held(APP_FILES)).toEqual([]);
  });

  it("refuses while two releases are in the precache: one is still arriving, or being cleared away", async () => {
    install(CHUNK, manifestOf("one"), manifestOf("two"));
    await expect(keepAppFiles(page("one", CHUNK))).rejects.toBeInstanceOf(ReleaseMismatch);
    await expect(keepAppFiles(page("two", CHUNK))).rejects.toBeInstanceOf(ReleaseMismatch);
    expect(held(APP_FILES)).toEqual([]);
  });

  it("refuses until the first release has finished installing", async () => {
    install(CHUNK, manifestOf("one"));
    active = null;
    await expect(keepAppFiles(page("one", CHUNK))).rejects.toBeInstanceOf(ReleaseMismatch);
    expect(held(APP_FILES)).toEqual([]);
  });

  it("writes nothing when a release clears a file away during the copy", async () => {
    install(CHUNK, STYLE, manifestOf("one"));
    const precache = store(PRECACHE);
    const match = precache.match;
    precache.match = async (key) => {
      precache.files.delete(full(STYLE));
      return match(key);
    };
    await expect(keepAppFiles(page("one", CHUNK))).rejects.toBeInstanceOf(ReleaseMismatch);
    expect(held(APP_FILES)).toEqual([]);
  });

  it("also keeps the fonts the page names", async () => {
    install(CHUNK, manifestOf("one"));
    const kept = await keepAppFiles(page("one", CHUNK, FONT));
    expect(kept.urls).toContain(FONT);
    expect(await (await store(APP_FILES).match(FONT))?.text()).toBe(`body of ${FONT}`);
    // The next trail of the same release doesn't fetch it again.
    expect((await keepAppFiles(page("one", CHUNK, FONT))).urls).toContain(FONT);
    expect(network).toHaveBeenCalledTimes(1);
  });

  it("refuses when the page's font is gone from the server: a new release is out", async () => {
    install(CHUNK, manifestOf("one"));
    network.mockResolvedValue(new Response("", { status: 404 }));
    await expect(keepAppFiles(page("one", CHUNK, FONT))).rejects.toBeInstanceOf(ReleaseMismatch);
    expect(held(APP_FILES)).toEqual([]);
  });

  /** A page with a hiker's review on it, as React writes text and as Next.js repeats it in its data. */
  const reviewed = (review: string, ...files: string[]) => {
    const text = review.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
    const data = JSON.stringify(JSON.stringify({ review })).replace(/</g, "\\u003c").replace(/>/g, "\\u003e");
    return page("one", CHUNK, ...files).replace("</body>", `<p title="${text}">${text}</p><script>self.__next_f.push([1,${data}])</script></body>`);
  };
  it.each([
    "/_next/static/nope",
    "/_next/static/chunks/newer.js",
    "/_next/static/media/../../../v1/me",
    `<link href="/_next/static/media/theirs.woff2"/>`,
    `<script src="/_next/static/chunks/newer.js"></script>`,
  ])("takes no file names from what a hiker wrote: %s", async (review) => {
    install(CHUNK, manifestOf("one"));
    const kept = await keepAppFiles(reviewed(review, FONT));
    expect(kept.urls.sort()).toEqual([CHUNK, FONT, manifestOf("one")].sort());
    expect(network.mock.calls.map(([url]) => url)).toEqual([FONT]);
  });

  it("takes no file names from an inline script, even one with a whole tag in it", async () => {
    install(CHUNK, manifestOf("one"));
    const html = page("one", CHUNK).replace("</body>", `<script type="application/ld+json">{"x":"<link href="/_next/static/media/theirs.woff2"/>"}</script></body>`);
    expect((await keepAppFiles(html)).urls.sort()).toEqual([CHUNK, manifestOf("one")].sort());
    expect(network).not.toHaveBeenCalled();
  });

  it("refuses a page whose script tag names a file that isn't installed", async () => {
    install(CHUNK, manifestOf("one"));
    const html = page("one", CHUNK).replace("</head>", `<script src="/_next/static/chunks/newer.js" async=""></script></head>`);
    await expect(keepAppFiles(html)).rejects.toBeInstanceOf(ReleaseMismatch);
  });

  it.each(["/_next/static/media/../../../v1/me", "/_next/static/media/..", "/_next/static/media/a/b.woff2", "/_next/static/media/%2e%2e/a.woff2"])("asks for no font under a name like %s", async (path) => {
    install(CHUNK, manifestOf("one"));
    await expect(keepAppFiles(page("one", CHUNK, path))).rejects.toBeInstanceOf(ReleaseMismatch);
    expect(network).not.toHaveBeenCalled();
  });

  it("a dropped connection isn't a mismatch, and writes nothing", async () => {
    install(CHUNK, manifestOf("one"));
    network.mockRejectedValue(new TypeError("Failed to fetch"));
    await expect(keepAppFiles(page("one", CHUNK, FONT))).rejects.toThrow("Failed to fetch");
    expect(held(APP_FILES)).toEqual([]);
  });

  it("when the phone fills up, leaves only what was there before", async () => {
    install(CHUNK, STYLE, manifestOf("one"));
    await store(APP_FILES).put(CHUNK, new Response("12345"));
    store(APP_FILES).room = 1;
    await expect(keepAppFiles(page("one", CHUNK))).rejects.toMatchObject({ name: "QuotaExceededError" });
    expect(held(APP_FILES)).toEqual([CHUNK]);
  });

  it("when the phone fills up, leaves what another download wrote meanwhile", async () => {
    install(CHUNK, STYLE, manifestOf("one"));
    const cache = store(APP_FILES);
    cache.room = 1;
    const put = cache.put;
    cache.put = async (key, response) => {
      await put(key, response);
      cache.files.set(full(manifestOf("one")), { body: "12345" });
    };
    await expect(keepAppFiles(page("one", CHUNK))).rejects.toMatchObject({ name: "QuotaExceededError" });
    expect(held(APP_FILES)).toEqual([manifestOf("one")]);
  });
});

describe("fetchPage", () => {
  const signal = new AbortController().signal;

  it("asks for the page past every cache", async () => {
    network.mockResolvedValue(new Response("<html>"));
    expect(await fetchPage("a-1", signal)).toBe("<html>");
    const [url, init] = network.mock.calls[0] ?? [];
    expect(url).toBe("/trails/a-1");
    expect(init).toMatchObject({ headers: { "X-Offline-Download": "1" }, cache: "no-store", signal });
  });

  it("says when the trail isn't listed, apart from a server error", async () => {
    network.mockResolvedValue(new Response("", { status: 404 }));
    await expect(fetchPage("a-1", signal)).rejects.toBeInstanceOf(NotListed);
    network.mockResolvedValue(new Response("", { status: 503 }));
    const failed = fetchPage("a-1", signal);
    await expect(failed).rejects.toThrow("503");
    await expect(failed).rejects.not.toBeInstanceOf(NotListed);
  });
});

describe("keepMapAssets", () => {
  it("keeps every map font and icon file the app serves, once", async () => {
    const dir = fileURLToPath(new URL("../../public/map/", import.meta.url));
    const served = readdirSync(dir, { recursive: true, withFileTypes: true })
      .filter((f) => f.isFile() && !/\.(txt|md)$/.test(f.name)) // the licences
      .map((f) => encodeURI(`/map/${`${f.parentPath}/${f.name}`.slice(dir.length).replace(/^\//, "")}`));
    const kept = await keepMapAssets();
    expect(kept.urls.sort()).toEqual(served.sort());
    expect(held(MAP_ASSETS)).toEqual(served);
    network.mockClear();
    expect((await keepMapAssets()).bytes).toBe(kept.bytes);
    expect(network).not.toHaveBeenCalled();
  });

  it("fails if one can't be fetched", async () => {
    network.mockImplementation(async (url) => new Response("", { status: url.includes("dark.png") ? 500 : 200 }));
    await expect(keepMapAssets()).rejects.toThrow("500");
  });
});

describe("stopping and pacing", () => {
  it("asks for six map files at once, never more, and keeps those that arrive when one fails", async () => {
    let open = 0;
    let most = 0;
    network.mockImplementation(async (url) => {
      most = Math.max(most, ++open);
      await new Promise((done) => setImmediate(done));
      open--;
      if (url === MAP_FILES[10]) throw new TypeError("Failed to fetch");
      return new Response("x");
    });
    await expect(keepMapAssets(new AbortController().signal)).rejects.toThrow("Failed to fetch");
    expect(most).toBe(6);
    expect(held(MAP_ASSETS)).toEqual(expect.arrayContaining(MAP_FILES.slice(0, 10)));
    // The next try asks only for the others.
    const first = network.mock.calls.map(([url]) => url).filter((url) => url !== MAP_FILES[10]);
    network.mockReset().mockImplementation(async () => new Response("x"));
    expect((await keepMapAssets()).urls.sort()).toEqual([...MAP_FILES].sort());
    expect(network.mock.calls.map(([url]) => url).sort()).toEqual(MAP_FILES.filter((url) => !first.includes(url)).sort());
  });

  it("stops at once when told to, and writes nothing more", async () => {
    install(CHUNK, manifestOf("one"));
    network.mockImplementation(() => new Promise(() => {})); // never answers, and ignores the signal
    const stop = new AbortController();
    const all = [keepAppFiles(page("one", CHUNK, FONT), stop.signal), keepMapAssets(stop.signal), keepPhotos(["https://tiles.example/p/1.webp"], stop.signal)];
    const settled = Promise.allSettled(all);
    await vi.waitFor(() => expect(network).toHaveBeenCalledTimes(1 + 6 + 1));
    stop.abort(new Error("removed"));
    expect(await settled).toEqual(all.map(() => ({ status: "rejected", reason: new Error("removed") })));
    expect(network).toHaveBeenCalledTimes(8);
    expect([...held(APP_FILES), ...held(MAP_ASSETS)]).toEqual([]);
  });

  it("gives up on a request that gets no answer: a photo is skipped, a map file fails", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      network.mockImplementation(() => new Promise(() => {}));
      const { signal } = new AbortController();
      const photos = keepPhotos(["https://tiles.example/p/1.webp"], signal);
      const files = expect(keepMapAssets(signal)).rejects.toMatchObject({ name: "TimeoutError" });
      await vi.advanceTimersByTimeAsync(30_000);
      expect(await photos).toEqual({ urls: [], bytes: 0 });
      await files;
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("keepPhotos", () => {
  it("keeps what it can fetch and skips the rest", async () => {
    const [good, missing, dropped] = ["https://tiles.example/p/1.webp", "https://tiles.example/p/2.webp", "https://tiles.example/p/3.webp"];
    network.mockImplementation(async (url) => {
      if (url === dropped) throw new TypeError("Failed to fetch");
      return new Response("photo", { status: url === missing ? 404 : 200 });
    });
    expect(await keepPhotos([good, missing, dropped])).toEqual({ urls: [good], bytes: 5 });
    expect(held(MAP_ASSETS)).toEqual([good]);
    // A custom header would make the photo host refuse the request.
    expect(network.mock.calls[0]?.[1]).toEqual({ mode: "cors", cache: "reload" });
  });

  it("a full phone skips photos rather than failing the download", async () => {
    store(MAP_ASSETS).room = 0;
    expect(await keepPhotos(["https://tiles.example/p/1.webp"])).toEqual({ urls: [], bytes: 0 });
  });
});

describe("putPage and dropFiles", () => {
  it("puts the page under its address with when it was saved", async () => {
    await putPage("a-1", "<html>é", 1234);
    const kept = await store(PAGES).match("/trails/a-1");
    expect(await kept?.text()).toBe("<html>é");
    expect(kept?.headers.get("X-Saved-At")).toBe("1234");
    expect(kept?.headers.get("Content-Type")).toBe("text/html; charset=utf-8");
  });

  it("keptNow lists everything kept, in the form dropFiles takes", async () => {
    await putPage("a-1", "a", 1);
    install(CHUNK, manifestOf("one"));
    await keepAppFiles(page("one", CHUNK));
    await keepPhotos(["https://tiles.example/p/a.webp"]);
    const kept = await keptNow();
    expect(kept.slugs).toEqual(["a-1"]);
    expect(kept.urls.sort()).toEqual([CHUNK, manifestOf("one"), "https://tiles.example/p/a.webp"].sort());
    await dropFiles(kept);
    expect(await keptNow()).toEqual({ slugs: [], urls: [] });
  });

  it("dropFiles leaves files another download uses", async () => {
    await putPage("a-1", "a", 1);
    await putPage("b-2", "b", 1);
    install(CHUNK, STYLE, manifestOf("one"));
    await keepAppFiles(page("one", CHUNK));
    const photos = ["https://tiles.example/p/a.webp", "https://tiles.example/p/b.webp"];
    await keepPhotos(photos);
    await dropFiles({ slugs: ["a-1"], urls: [STYLE, photos[0] ?? ""] });
    expect(held(PAGES)).toEqual(["/trails/b-2"]);
    expect(held(APP_FILES)).toEqual([CHUNK, manifestOf("one")].sort());
    expect(held(MAP_ASSETS)).toEqual([photos[1]]);
  });
});
