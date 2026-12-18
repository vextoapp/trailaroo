import type { ApiActivity, ApiActivityDetail } from "@trailaroo/core/api";
import { MY_ACTIVITIES_MAX } from "@trailaroo/core/api";
import { describe, expect, it, vi } from "vitest";
import type { Recording } from "./db";
import { goneFromAccount, inLogbook, localHike, logbookAccount, mergeLogbook, needsLocalRow, serverHike } from "./hike";

vi.mock("../lighthouse", () => ({ identifyMember: async () => {} }));

const rec = (id: string, o: Partial<Recording> & { saved?: boolean } = {}): Recording => {
  const { saved = false, ...rest } = o;
  return {
    id, activity: "hiking", state: "finished", startedAt: 1000, endedAt: 61_000, pauses: [], autoPauses: [], gaps: [], nextSeq: 0,
    batterySaver: false, autoPauseOn: true, offRouteOn: true, upload: { created: true, sentSeq: 0, finishQueued: false, saved },
    ...rest,
  };
};
const api = (id: string, startedAt: number, o: Partial<ApiActivity> = {}): ApiActivity => ({
  id, activity: "walking", trail: null, startedAt, endedAt: startedAt + 60_000, durationS: 60, movingS: 50, distanceM: 1000, estimatedM: 200,
  gainM: 10, lossM: 12, climbSource: "terrain", name: "From the account", note: null, pauses: [], autoPauses: [], gaps: [], waypoints: [], pointCount: 2, ...o,
});

describe("hikes deleted in the account from another device", () => {
  it("are this account's hikes that were saved before the list was asked for and aren't in it", () => {
    const local = [rec("kept", { owner: "me", saved: true }), rec("gone", { owner: "me", saved: true }), rec("just-saved", { owner: "me", saved: true }), rec("unsaved", { owner: "me" }), rec("theirs", { owner: "them", saved: true })];
    const savedBefore = new Set(["kept", "gone", "theirs"]);
    expect(goneFromAccount(local, savedBefore, { account: "me", activities: [api("kept", 1)] }, "me")).toEqual(["gone"]);
  });

  it("are none when the list is another account's (the session changed before the phone heard of it)", () => {
    const local = [rec("gone", { owner: "me", saved: true })];
    expect(goneFromAccount(local, new Set(["gone"]), { account: "them", activities: [] }, "me")).toEqual([]);
  });

  it("are none when the list may be cut short, or the account isn't known", () => {
    const local = [rec("gone", { owner: "me", saved: true })];
    const full = Array.from({ length: MY_ACTIVITIES_MAX }, (_, i) => api(`a${i}`, i));
    expect(goneFromAccount(local, new Set(["gone"]), { account: "me", activities: full }, "me")).toEqual([]);
    expect(goneFromAccount(local, new Set(["gone"]), { account: "me", activities: [] }, undefined)).toEqual([]);
  });
});

describe("which hikes the logbook shows", () => {
  it("shows this account's finished hikes and those recorded signed out, never another account's", () => {
    expect(inLogbook(rec("a", { owner: "me" }), "me")).toBe(true);
    expect(inLogbook(rec("a"), "me")).toBe(true);
    expect(inLogbook(rec("a"), undefined)).toBe(true);
    expect(inLogbook(rec("a", { owner: "someone" }), "me")).toBe(false);
    expect(inLogbook(rec("a", { owner: "me" }), undefined)).toBe(false);
    expect(inLogbook(rec("a", { state: "recording" }), "me")).toBe(false);
    // Started signed in, account not known yet: only shown in the session it was recorded in.
    expect(inLogbook(rec("a", { ownerPending: "s1" }), "me", "s1", true)).toBe(true);
    expect(inLogbook(rec("a", { ownerPending: "s1" }), "me", "s1", false)).toBe(false); // the marker isn't followed: fail closed
    expect(inLogbook(rec("a", { ownerPending: "s1" }), "me", "s2", true)).toBe(false);
    expect(inLogbook(rec("a", { upload: { created: true, sentSeq: 0, finishQueued: true, saved: false, gone: true } }), "me")).toBe(false);
  });
  it("needs a row from the phone when a hike isn't saved, or isn't in the account's list", () => {
    expect(needsLocalRow(rec("a"), new Set(["a"]))).toBe(true);
    expect(needsLocalRow(rec("a", { saved: true }), new Set(["a"]))).toBe(false);
    expect(needsLocalRow(rec("a", { saved: true }), new Set())).toBe(true);
  });
});

describe("mergeLogbook", () => {
  it("lists both, newest first, one row per hike", () => {
    const rows = mergeLogbook(
      [api("s1", 5000), api("both", 3000)],
      [
        { recording: rec("both", { startedAt: 3000, saved: true, name: "Phone name" }), distanceM: 1, movingS: 1 },
        { recording: rec("p1", { startedAt: 9000 }), distanceM: 400, movingS: 300 },
      ],
    );
    expect(rows.map((r) => r.id)).toEqual(["p1", "s1", "both"]);
    expect(rows.find((r) => r.id === "both")).toMatchObject({ name: "From the account", onPhone: false, distanceM: 1200 });
    expect(rows[0]).toMatchObject({ onPhone: true, distanceM: 400, movingS: 300, name: null });
  });
  it("leaves out hikes deleted here that the account still lists", () => {
    expect(mergeLogbook([api("x", 1000), api("y", 2000)], [], new Set(["x"])).map((r) => r.id)).toEqual(["y"]);
  });
  it("shows the phone's copy while its changes aren't saved", () => {
    const rows = mergeLogbook([api("x", 1000)], [{ recording: rec("x", { name: "Renamed" }), distanceM: 5, movingS: 6 }]);
    expect(rows).toEqual([expect.objectContaining({ id: "x", name: "Renamed", onPhone: true })]);
  });
});

describe("localHike and serverHike", () => {
  it("works out the phone's stats from its points, with GPS climb", () => {
    const points = [0, 1, 2].map((i) => ({ seq: i, t: 1000 + i * 30_000, lon: 149.1 + i * 0.001, lat: -35.3, ele: 600 + i * 20, accuracy: 5, speed: null }));
    const h = localHike(rec("a", { name: "Loop", trail: { slug: "t", name: "Gibraltar Peak", lines: [], lengthM: 1, routeType: "loop", start: [149, -35] } }), points);
    expect(h).toMatchObject({ name: "Loop", trailName: "Gibraltar Peak", climbSource: "gps", endedAt: 61_000 });
    expect(h.stats.distanceM).toBeGreaterThan(150);
    expect(h.stats.gainM).toBe(40);
    expect(h.stats.durationS).toBe(60);
  });
  it("takes the account's stats and turns its points into the phone's shape", () => {
    const a: ApiActivityDetail = { ...api("s", 1000, { name: null }), points: [[1000, 149, -35, null, 5], [2000, 149.001, -35, 610, 4]] };
    const h = serverHike(a);
    expect(h).toMatchObject({ name: "", climbSource: "terrain", stats: { distanceM: 1000, estimatedM: 200, movingS: 50, gainM: 10, lossM: 12 } });
    expect(h.points[1]).toEqual({ seq: 1, t: 2000, lon: 149.001, lat: -35, ele: 610, accuracy: 4, speed: null });
  });
});

describe("logbookAccount", () => {
  it("asks the API, and offline falls back to the account last seen in this session", async () => {
    expect(await logbookAccount({ signedIn: () => true, ask: async () => "me", stored: () => "old" })).toBe("me");
    expect(await logbookAccount({ signedIn: () => true, ask: async () => undefined, stored: () => "me" })).toBe("me");
    expect(await logbookAccount({ signedIn: () => false, ask: async () => "me", stored: () => "me" })).toBeUndefined();
    expect(await logbookAccount({ signedIn: () => true, ask: async () => undefined, stored: () => undefined })).toBeUndefined();
  });

  it("doesn't wait forever for an answer that never comes", async () => {
    const hung = () => new Promise<string | undefined>(() => {});
    expect(await logbookAccount({ signedIn: () => true, ask: hung, stored: () => "me", waitMs: 10 })).toBe("me");
  });

  it("asks again when the session changed while it was asking", async () => {
    let epoch = "1";
    const answers = ["account-a", "account-b"];
    const ask = async () => {
      const id = answers.shift();
      if (id === "account-a") epoch = "2"; // another tab signed in as B while A's answer was on its way
      return id;
    };
    expect(await logbookAccount({ signedIn: () => true, ask, stored: () => undefined, epoch: () => epoch })).toBe("account-b");
  });
});
