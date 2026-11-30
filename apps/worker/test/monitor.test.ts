import { describe, expect, it, vi } from "vitest";
import { startMonitor } from "../src/monitor";

describe("startMonitor", () => {
  it("does nothing, and loads nothing, without a DSN", async () => {
    const load = vi.fn();
    const monitor = await startMonitor(undefined, load);
    expect(monitor.enabled).toBe(false);
    expect(load).not.toHaveBeenCalled();
  });

  it("falls back to a no-op monitor when Sentry can't be loaded, so the run still writes the file", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const monitor = await startMonitor("https://key@example.ingest.sentry.io/1", () => Promise.reject(new Error("Cannot find package '@sentry/node'")));
    expect(monitor.enabled).toBe(false);
    expect(() => monitor.checkIn()("ok")).not.toThrow();
    await expect(monitor.flush()).resolves.toBeUndefined();
    expect(warn).toHaveBeenCalledWith(expect.stringContaining("monitoring is off"));
    warn.mockRestore();
  });
});
