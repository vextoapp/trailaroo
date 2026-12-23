import { describe, expect, it } from "vitest";
import { alertNote } from "./alert-note";
import type { Recording } from "./db";

const trail = { slug: "t", name: "T", lines: [], lengthM: 1, routeType: "loop" as const, start: [149, -35] as [number, number] };
const base: Recording = {
  id: "r", activity: "hiking", trail, state: "recording", startedAt: 0, pauses: [], autoPauses: [], gaps: [], nextSeq: 0, batterySaver: false, autoPauseOn: true, offRouteOn: true,
  armed: true, offRoute: { off: false, streak: 0 }, upload: { created: false, sentSeq: 0, finishQueued: false, saved: false },
};
const note = (r: Partial<Recording>, accuracy = 5, autoPaused = false) => alertNote({ ...base, ...r }, { accuracy, autoPaused });

describe("alertNote", () => {
  it("says nothing while the alert works, has just fired, or no trail is followed", () => {
    expect(note({})).toBeUndefined();
    expect(note({ offRoute: { off: true, streak: 2 } }, 40)).toBeUndefined();
    expect(note({ trail: undefined, offRouteOn: false })).toBeUndefined();
  });
  it("gives the reason in every other state", () => {
    expect(note({ offRouteOn: false, armed: false })).toBe("record.alerts.off");
    expect(note({ state: "paused", offRoute: { off: true, streak: 2 } })).toBe("record.offRoute.pausedBody");
    expect(note({ armed: undefined })).toBe("record.alerts.notYet");
    expect(note({ offRoute: { off: true, streak: 2 }, onPurpose: true })).toBe("record.offRoute.quiet");
    expect(note({}, 5, true)).toBe("record.alerts.resting");
    expect(note({}, 21)).toBe("record.alerts.weak");
  });
  it("says it's waiting for GPS after a reload, until the first fix", () => {
    const waiting = (r: Partial<Recording>) => alertNote({ ...base, ...r }, { accuracy: undefined, autoPaused: false });
    expect(waiting({})).toBe("record.alerts.waiting");
    expect(waiting({ inBreak: true })).toBe("record.alerts.waiting");
    // Still the reason that comes first in each of these.
    expect(waiting({ offRouteOn: false })).toBe("record.alerts.off");
    expect(waiting({ state: "paused" })).toBe("record.offRoute.pausedBody");
    expect(waiting({ armed: undefined })).toBe("record.alerts.notYet");
    expect(waiting({ offRoute: { off: true, streak: 2 } })).toBeUndefined();
  });
  it("says the alert is held at a break even while they rest there: moving on doesn't bring it back", () => {
    expect(note({ inBreak: true }, 40, true)).toBe("record.alerts.held");
  });
});
