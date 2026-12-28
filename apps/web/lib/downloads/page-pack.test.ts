import { readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { APP_FILES, dropFiles, fetchPage, keepAppFiles, keepMapAssets, keepPhotos, MAP_ASSETS, NotListed, PAGES, putPage, ReleaseMismatch } from "./page-pack";

const ORIGIN = "https://app.example";
const full = (url: string) => new URL(url, ORIGIN).href;
const path = (url: string) => (url.startsWith(ORIGIN) ? url.slice(ORIGIN.length) : url);

/** Cache Storage in memory: what the code under test calls, and no more. Writes fail once `room` runs out. */
class Store {
  files = new Map<string, Response>();
  room = Number.POSITIVE_INFINITY;
  keys = async () => [...this.files.keys()].map((url) => new Request(url));
  match = async (key: string | Request) => this.files.get(typeof key === "string" ? full(key) : key.url)?.clone();
  put = async (key: string, response: Response) => {
    if (this.room-- <= 0) throw new DOMException("full", "QuotaExceededError");
    this.files.set(full(key), response);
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
  for (const url of urls) store(PRECACHE).files.set(full(url), new Response("12345"));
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
      cache.files.set(full(manifestOf("one")), new Response("12345"));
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
    expect(network.mock.calls[0]?.[1]).toEqual({ mode: "cors" });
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
