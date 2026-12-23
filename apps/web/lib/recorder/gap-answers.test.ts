import type { Gap } from "@trailaroo/core/recording";
import { describe, expect, it } from "vitest";
import type { OutboxEntry } from "../outbox";
import { hikeAnswer, queuedChoices, withChoices, withLengths } from "./gap-answers";

const gap = (from: number, extra: Partial<Gap> = {}): Gap => ({ from, to: from + 100, fromAt: [149, -35], toAt: [149.01, -35], ...extra });
const body = (gaps: unknown[], extra: object = {}) => ({
  id: "h", activity: "hiking", gaps, durationS: 60, movingS: 50, distanceM: 400, estimatedM: 90, gainM: 5, lossM: 4, climbSource: "gps", pointCount: 3, ...extra,
});

describe("the account's answer to a change", () => {
  it("is read when it's about this hike and in the right shape, and ignored otherwise", () => {
    expect(hikeAnswer(body([gap(1, { repair: "trail", addedM: 90 })]), "h")).toEqual({
      id: "h", gaps: [gap(1, { repair: "trail", addedM: 90 })], durationS: 60, movingS: 50, distanceM: 400, estimatedM: 90, gainM: 5, lossM: 4, climbSource: "gps",
    });
    for (const bad of [null, {}, body([{ from: 1 }]), body([], { distanceM: "far" }), body([gap(1, { addedM: "9" as unknown as number })])]) expect(hikeAnswer(bad, "h")).toBeUndefined();
    expect(hikeAnswer(body([]), "other")).toBeUndefined();
  });
  it("gives its length to a gap whose choice is still the same, and takes away one it couldn't fill", () => {
    const mine = [gap(1, { repair: "trail", addedM: 80 }), gap(2, { repair: "trail", addedM: 70 }), gap(3, { repair: "straight", addedM: 60 }), gap(4)];
    const theirs = [gap(1, { repair: "trail", addedM: 90 }), gap(2, { repair: "trail" }), gap(3, { repair: "trail", addedM: 65 })];
    expect(withLengths(mine, theirs)).toEqual([gap(1, { repair: "trail", addedM: 90 }), gap(2, { repair: "trail" }), gap(3, { repair: "straight", addedM: 60 }), gap(4)]);
  });
});

describe("choices waiting to go", () => {
  const entry = (key: string, extra: Partial<OutboxEntry> = {}): OutboxEntry => ({ key, method: "PATCH", path: "/v1/activities/h", body: { gapRepairs: [{ from: 1, repair: "trail" }] }, owner: "me", createdAt: 0, attempts: 0, state: "queued", ...extra });
  it("are this hike's and this account's, still queued", () => {
    const list = [entry("a"), entry("b", { state: "failed" }), entry("c", { owner: "you" }), entry("d", { path: "/v1/activities/i" }), entry("e", { body: { name: "x" } }), entry("f", { body: { gapRepairs: [{ from: 2, repair: "none" }] } })];
    expect(queuedChoices(list, "h", "me")).toEqual([{ key: "a", from: 1, repair: "trail" }, { key: "f", from: 2, repair: "none" }]);
    expect(queuedChoices([entry("a", { owner: undefined })], "h", undefined)).toEqual([]);
  });
  it("show over the gaps loaded, the last one for a gap winning", () => {
    const gaps = [gap(1, { repair: "straight", addedM: 5 }), gap(2), gap(3, { repair: "straight", addedM: 7 })];
    const chosen = [{ key: "a", from: 1, repair: "trail" }, { key: "b", from: 1, repair: "none" }, { key: "c", from: 2, repair: "trail" }, { key: "d", from: 9, repair: "trail" }] as const;
    expect(withChoices(gaps, chosen, (_, r) => (r === "trail" ? 42 : undefined))).toEqual([gap(1, { repair: "none" }), gap(2, { repair: "trail", addedM: 42 }), gaps[2]]);
  });
});
