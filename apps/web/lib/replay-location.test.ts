import { distanceM, type Position } from "@trailaroo/core/client";
import type { Fix } from "@trailaroo/core/recording";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { replaySource } from "./replay-location";

const START: Position = [149.13, -35.28];
// About 100 m due north: one degree of latitude is ~111.2 km.
const END: Position = [149.13, -35.28 + 100 / 111_195.08];

describe("replaySource", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(1_000_000);
  });
  afterEach(() => vi.useRealTimers());

  it("walks a 100 m track at 1 m/s, one fix a second, from its start to its end", () => {
    const track: Position[] = [START, END];
    const fixes: Fix[] = [];
    replaySource(track, { speedMps: 1, everyMs: 1000 }).watch((f) => fixes.push(f), () => {});
    vi.advanceTimersByTime(200_000);
    expect(fixes).toHaveLength(101);
    expect([fixes[0]?.lon, fixes[0]?.lat]).toEqual(START);
    const last = fixes.at(-1) as Fix;
    expect(distanceM([last.lon, last.lat], END)).toBeLessThan(1);
    for (let i = 1; i < fixes.length; i++) expect((fixes[i] as Fix).t - (fixes[i - 1] as Fix).t).toBe(1000);
  });

  it("stops when unsubscribed", () => {
    const fixes: Fix[] = [];
    const stop = replaySource([START, END], { speedMps: 1, everyMs: 1000 }).watch((f) => fixes.push(f), () => {});
    vi.advanceTimersByTime(3000);
    stop();
    vi.advanceTimersByTime(50_000);
    expect(fixes).toHaveLength(4);
  });

  it("current() is the track's start", async () => {
    await expect(replaySource([START, END]).current()).resolves.toEqual(START);
  });
});
