import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { LiveSnapshot } from "./recorder";

const resume = vi.fn();
const flag = vi.fn();
const subscribe = vi.fn((l: (s: LiveSnapshot) => void) => {
  l({ recording: undefined, statsAt: 0, autoPaused: false, elsewhere: false, storageFull: false, writeFailed: false });
  return () => {};
});
vi.mock("./recorder", () => ({ recorder: () => ({ resume, subscribe }) }));
vi.mock("./recording-flag", () => ({ setRecordingFlag: flag }));
vi.mock("./wake-lock", () => ({ keepAwake: () => ({ supported: true, release: () => {} }) }));

let doc: EventTarget & { hidden: boolean };
const flush = () => new Promise((r) => setTimeout(r, 0));
beforeEach(() => {
  vi.clearAllMocks();
  doc = Object.assign(new EventTarget(), { hidden: false });
  vi.stubGlobal("document", doc);
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => vi.unstubAllGlobals());

describe("keepRecording", () => {
  it("clears a stale flag once the recorder has looked and found nothing open", async () => {
    resume.mockResolvedValue(undefined);
    const { keepRecording } = await import("./recording-keeper");
    const stop = keepRecording();
    await flush();
    expect(flag).toHaveBeenCalledWith(false);
    stop();
  });

  it("keeps the flag when the recorder can't open, and looks again when the page is visible", async () => {
    resume.mockRejectedValueOnce(new Error("blocked")).mockResolvedValueOnce(undefined);
    const { keepRecording } = await import("./recording-keeper");
    const stop = keepRecording();
    await flush();
    expect(flag).not.toHaveBeenCalled();
    doc.dispatchEvent(new Event("visibilitychange"));
    await flush();
    expect(resume).toHaveBeenCalledTimes(2);
    expect(flag).toHaveBeenCalledWith(false);
    stop();
  });

  it("looks again every time the page is visible, with one subscription", async () => {
    // "Recording in another tab" settles the first look; that tab may have closed by the next visit.
    resume.mockResolvedValue(undefined);
    const { keepRecording } = await import("./recording-keeper");
    const stop = keepRecording();
    await flush();
    doc.dispatchEvent(new Event("visibilitychange"));
    doc.dispatchEvent(new Event("visibilitychange"));
    await flush();
    expect(resume).toHaveBeenCalledTimes(3);
    expect(subscribe).toHaveBeenCalledTimes(1);
    doc.hidden = true;
    doc.dispatchEvent(new Event("visibilitychange"));
    await flush();
    expect(resume).toHaveBeenCalledTimes(3);
    stop();
  });
});
