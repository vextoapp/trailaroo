import { describe, expect, it, vi } from "vitest";
import { createForecastCache } from "../src/weather-cache";
import fixture from "./fixtures/open-meteo.json";

const CELL = "-339_1512";
const T0 = Date.UTC(2026, 10, 29, 23, 20) / 1000; // 30 Nov 2026 10:20 AEDT, inside the fixture's range
const MIN = 60;

const ok = () => vi.fn(async (_url: string): Promise<unknown> => fixture);

describe("createForecastCache", () => {
  it("fetches the cell centre from the given base", async () => {
    const fetcher = ok();
    await createForecastCache("http://127.0.0.1:3199", fetcher).get(CELL, T0);
    expect(fetcher.mock.calls[0]?.[0]).toMatch(/^http:\/\/127\.0\.0\.1:3199\/v1\/forecast\?latitude=-33\.85&longitude=151\.25&/);
  });
  it("serves a copy for an hour", async () => {
    const fetcher = ok();
    const cache = createForecastCache("http://x", fetcher);
    await cache.get(CELL, T0);
    const again = await cache.get(CELL, T0 + 59 * MIN);
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(again.fetchedAt).toBe(T0);
  });
  it("refetches after an hour", async () => {
    const fetcher = ok();
    const cache = createForecastCache("http://x", fetcher);
    await cache.get(CELL, T0);
    const fresh = await cache.get(CELL, T0 + 61 * MIN);
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(fresh.fetchedAt).toBe(T0 + 61 * MIN);
  });
  it("shares one fetch between concurrent requests", async () => {
    const fetcher = ok();
    const cache = createForecastCache("http://x", fetcher);
    const [a, b] = await Promise.all([cache.get(CELL, T0), cache.get(CELL, T0)]);
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(a).toBe(b);
  });
  it("on a failure, serves the old copy with its real fetch time for up to 6 hours", async () => {
    const fetcher = ok();
    const cache = createForecastCache("http://x", fetcher);
    await cache.get(CELL, T0);
    fetcher.mockRejectedValue(new Error("down"));
    const stale = await cache.get(CELL, T0 + 120 * MIN);
    expect(stale.fetchedAt).toBe(T0);
    await expect(cache.get(CELL, T0 + 420 * MIN)).rejects.toThrow("down");
  });
  it("backs off for 10 minutes after a failure, then retries", async () => {
    const fetcher = vi.fn(async (_url: string): Promise<unknown> => Promise.reject(new Error("429")));
    const cache = createForecastCache("http://x", fetcher);
    await expect(cache.get(CELL, T0)).rejects.toThrow("429");
    await expect(cache.get(CELL, T0 + 1 * MIN)).rejects.toThrow("429");
    expect(fetcher).toHaveBeenCalledTimes(1);
    fetcher.mockResolvedValue(fixture);
    const fresh = await cache.get(CELL, T0 + 11 * MIN);
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(fresh.fetchedAt).toBe(T0 + 11 * MIN);
  });
  it("serves the old copy during the back-off without fetching", async () => {
    const fetcher = ok();
    const cache = createForecastCache("http://x", fetcher);
    await cache.get(CELL, T0);
    fetcher.mockRejectedValue(new Error("down"));
    await cache.get(CELL, T0 + 120 * MIN);
    const stale = await cache.get(CELL, T0 + 121 * MIN);
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(stale.fetchedAt).toBe(T0);
  });
  it("throws when the first fetch fails", async () => {
    const cache = createForecastCache("http://x", async () => Promise.reject(new Error("down")));
    await expect(cache.get(CELL, T0)).rejects.toThrow("down");
  });
  it("refuses a malformed cell without fetching", async () => {
    const fetcher = ok();
    await expect(createForecastCache("http://x", fetcher).get("abc", T0)).rejects.toThrow();
    expect(fetcher).not.toHaveBeenCalled();
  });
});
