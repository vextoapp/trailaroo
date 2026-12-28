import { beforeEach, describe, expect, it, vi } from "vitest";
import { keptAndRefreshed } from "./sw-map-files";

const ICONS = "https://app.example/map/sprites/light.png";
const files = new Map<string, Response>();
const network = vi.fn<(url: string, init?: RequestInit) => Promise<Response>>();
const cache = {
  match: async (url: string) => files.get(url)?.clone(),
  put: async (url: string, response: Response) => void files.set(url, response),
};
/** One load of the file: what the page got, once the background work is done. */
async function load() {
  const work: Promise<unknown>[] = [];
  const got = await keptAndRefreshed("maps", ICONS, { waitUntil: (p) => void work.push(p) });
  await Promise.all(work); // rejects if a failed refresh isn't handled
  return { text: await got?.text(), work: work.length };
}

beforeEach(() => {
  files.clear();
  files.set(ICONS, new Response("old"));
  network.mockReset();
  vi.stubGlobal("caches", { match: cache.match, open: async () => cache });
  vi.stubGlobal("fetch", network);
});

describe("keptAndRefreshed", () => {
  it("gives the kept file at once, and a changed one from the second load on", async () => {
    network.mockImplementation(async () => new Response("new"));
    expect(await load()).toEqual({ text: "old", work: 1 });
    expect(await load()).toEqual({ text: "new", work: 1 });
    expect(network.mock.calls[0]).toEqual([ICONS, { cache: "no-cache" }]);
  });

  it("doesn't wait for the network", async () => {
    network.mockReturnValue(new Promise(() => {}));
    expect(await (await keptAndRefreshed("maps", ICONS, { waitUntil: () => {} }))?.text()).toBe("old");
  });

  it("leaves the kept file after an error, with no signal, or when the answer breaks off", async () => {
    network.mockResolvedValueOnce(new Response("oops", { status: 500 }));
    network.mockRejectedValueOnce(new TypeError("Failed to fetch"));
    network.mockResolvedValueOnce(new Response(new ReadableStream({ start: (c) => c.error(new TypeError("network error")) })));
    for (let i = 0; i < 3; i++) expect((await load()).text).toBe("old");
    expect(await files.get(ICONS)?.text()).toBe("old");
  });

  it("never starts keeping a file, nor brings back one that was deleted meanwhile", async () => {
    network.mockImplementation(async () => { files.clear(); return new Response("new"); });
    expect((await load()).text).toBe("old");
    expect(files.size).toBe(0);
    network.mockClear();
    expect(await load()).toEqual({ text: undefined, work: 0 });
    expect(network).not.toHaveBeenCalled();
  });
});
