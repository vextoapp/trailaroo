import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { isRecording, recordingFlag, setRecordingFlag } from "./recording-flag";

let store: Map<string, string>;
let win: EventTarget;
beforeEach(() => {
  store = new Map();
  win = new EventTarget();
  vi.stubGlobal("window", win);
  vi.stubGlobal("localStorage", { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => store.set(k, v), removeItem: (k: string) => store.delete(k) });
});
afterEach(() => vi.unstubAllGlobals());

describe("recording flag", () => {
  it("is off until set, then on, then off", () => {
    expect(recordingFlag()).toBe(false);
    setRecordingFlag(true);
    expect(recordingFlag()).toBe(true);
    setRecordingFlag(false);
    expect(recordingFlag()).toBe(false);
  });
  it("tells this tab's listeners when it changes", () => {
    const heard = vi.fn();
    win.addEventListener("trailaroo:recording", heard);
    setRecordingFlag(true);
    expect(heard).toHaveBeenCalledTimes(1);
  });
  it("is off, not an error, when storage is blocked", () => {
    vi.stubGlobal("localStorage", { getItem: () => { throw new Error("blocked"); }, setItem: () => { throw new Error("blocked"); }, removeItem: () => { throw new Error("blocked"); } });
    expect(() => setRecordingFlag(true)).not.toThrow();
    expect(recordingFlag()).toBe(false);
  });
  it("is over once another tab ends the recording", () => {
    setRecordingFlag(true);
    store.clear(); // as the other tab does
    expect(isRecording()).toBe(false);
  });
  it("still knows of this tab's recording when storage is blocked", () => {
    const blocked = () => { throw new Error("blocked"); };
    vi.stubGlobal("localStorage", { getItem: blocked, setItem: blocked, removeItem: blocked });
    setRecordingFlag(true);
    expect(isRecording()).toBe(true);
    setRecordingFlag(false);
    expect(isRecording()).toBe(false);
  });
});
