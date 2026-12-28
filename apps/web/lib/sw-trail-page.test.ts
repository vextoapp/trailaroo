import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { markKept, trailPage } from "./sw-trail-page";

const URL_ = "https://app.example/trails/a-1";
const HTML = '<!DOCTYPE html><html lang="en-AU" class="x"><head></head><body><pre>&lt;html</pre><script>"<html>"</script></body></html>';
const keptPage = () => new Response(HTML, { headers: { "Content-Type": "text/html; charset=utf-8", "X-Saved-At": "1767000000000", "X-Frame-Options": "DENY" } });
const page = new Request(URL_);
const rsc = new Request(URL_, { headers: { RSC: "1" } });
const kept = async () => keptPage();
const nothing = async () => undefined;
const answers = (status: number) => async () => new Response("live", { status });
const noSignal = async (): Promise<Response> => { throw new TypeError("Failed to fetch"); };
const silent = () => new Promise<Response>(() => {});

describe("trailPage", () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  it("gives the network's page when there is one", async () => {
    const live = new Response("live");
    expect(await trailPage({ request: page, network: async () => live, kept })).toBe(live);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("passes on a redirect, which a page load sees as status 0", async () => {
    const redirect = Object.defineProperty(new Response(), "status", { value: 0 });
    expect(await trailPage({ request: page, network: async () => redirect, kept })).toBe(redirect);
  });

  it("with no signal, gives the kept page, marked with when it was saved", async () => {
    const got = await trailPage({ request: page, network: noSignal, kept });
    expect(got.status).toBe(200);
    const html = await got.text();
    expect(html).toContain('data-saved-at="1767000000000"');
    expect(html).not.toContain("data-unlisted");
  });

  it("gives the kept page when the network hasn't answered in 5 seconds", async () => {
    let got: Response | undefined;
    void trailPage({ request: page, network: silent, kept }).then((r) => { got = r; });
    await vi.advanceTimersByTimeAsync(4999);
    expect(got).toBeUndefined();
    await vi.advanceTimersByTimeAsync(1);
    expect(await got?.text()).toContain("data-saved-at");
  });

  it("a link followed inside the app gives up after 2 seconds: the page load that follows waits its own 5", async () => {
    let got: Response | undefined;
    void trailPage({ request: rsc, network: silent, kept }).then((r) => { got = r; });
    await vi.advanceTimersByTimeAsync(1999);
    expect(got).toBeUndefined();
    await vi.advanceTimersByTimeAsync(1);
    expect(got?.type).toBe("error");
  });

  it("with nothing kept, waits for a slow network as long as it takes", async () => {
    const network = () => new Promise<Response>((done) => setTimeout(() => done(new Response("slow")), 20_000));
    const got = [page, rsc].map((request) => trailPage({ request, network, kept: nothing }));
    await vi.advanceTimersByTimeAsync(20_000);
    for (const answer of got) expect(await (await answer).text()).toBe("slow");
  });

  it("a trail that's gone opens from the kept page, marked unlisted", async () => {
    const got = await trailPage({ request: page, network: answers(404), kept });
    expect(got.status).toBe(200);
    expect(await got.text()).toMatch(/<html [^>]*data-unlisted/);
  });

  it("a trail that's gone with nothing kept stays not found", async () => {
    const got = await trailPage({ request: page, network: answers(404), kept: nothing });
    expect(got.status).toBe(404);
    expect(await got.text()).toBe("live");
  });

  it("gives the kept page when the server fails, and doesn't call it unlisted", async () => {
    const got = await trailPage({ request: page, network: answers(500), kept });
    expect(got.status).toBe(200);
    expect(await got.text()).not.toContain("data-unlisted");
  });

  it("throws with no network and nothing kept, so the visited copy or the offline page can answer", async () => {
    await expect(trailPage({ request: page, network: noSignal, kept: nothing })).rejects.toThrow("Failed to fetch");
  });

  it("a link followed inside the app fails instead, so Next.js loads the page itself", async () => {
    for (const network of [noSignal, answers(404), answers(500)]) expect((await trailPage({ request: rsc, network, kept })).type).toBe("error");
    expect((await trailPage({ request: rsc, network: answers(404), kept: nothing })).status).toBe(404);
    expect(await (await trailPage({ request: rsc, network: answers(200), kept })).text()).toBe("live");
  });
});

describe("markKept", () => {
  it("changes only the opening html tag, and keeps the headers", async () => {
    const got = await markKept(keptPage(), true);
    expect(await got.text()).toBe(HTML.replace('<html lang="en-AU"', '<html data-saved-at="1767000000000" data-unlisted lang="en-AU"'));
    expect([...got.headers]).toEqual([...keptPage().headers]);
  });
});
