import { afterEach, expect, it, vi } from "vitest";

afterEach(() => vi.unstubAllGlobals());

it("closes the audio when a recording ends, and a later Start opens it again", async () => {
  const made: { resume: ReturnType<typeof vi.fn>; close: ReturnType<typeof vi.fn> }[] = [];
  vi.stubGlobal("AudioContext", class {
    resume = vi.fn(async () => {});
    close = vi.fn(async () => {});
    constructor() {
      made.push(this);
    }
  });
  const { closeAudio, unlockAudio } = await import("./alert-sound");
  closeAudio(); // nothing open yet
  unlockAudio();
  unlockAudio();
  expect(made).toHaveLength(1);
  closeAudio();
  closeAudio();
  expect(made[0]?.close).toHaveBeenCalledTimes(1);
  unlockAudio();
  expect(made).toHaveLength(2);
});
