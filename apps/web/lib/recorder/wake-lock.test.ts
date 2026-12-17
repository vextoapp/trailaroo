import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { awakeHeld, keepAwake, retryAwake, subscribeAwake } from "./wake-lock";

type Sentinel = EventTarget & { release: ReturnType<typeof vi.fn> };
const sentinel = (): Sentinel => Object.assign(new EventTarget(), { release: vi.fn(async () => {}) });

let doc: EventTarget & { hidden: boolean };
let request: ReturnType<typeof vi.fn>;
const flush = () => new Promise((r) => setTimeout(r, 0));

beforeEach(() => {
  doc = Object.assign(new EventTarget(), { hidden: false });
  request = vi.fn();
  vi.stubGlobal("document", doc);
  vi.stubGlobal("navigator", { wakeLock: { request } });
});
afterEach(() => vi.unstubAllGlobals());

describe("keepAwake", () => {
  it("is unsupported without a Wake Lock", () => {
    vi.stubGlobal("navigator", {});
    expect(keepAwake().supported).toBe(false);
    expect(awakeHeld()).toBe(false);
  });

  it("holds a lock, and says so, until released", async () => {
    const s = sentinel();
    request.mockResolvedValue(s);
    const seen: boolean[] = [];
    const off = subscribeAwake(() => seen.push(awakeHeld()));
    const k = keepAwake();
    await flush();
    expect(awakeHeld()).toBe(true);
    k.release();
    expect(s.release).toHaveBeenCalled();
    expect(awakeHeld()).toBe(false);
    expect(seen).toEqual([true, false]);
    off();
  });

  it("releases a lock that arrives after release() (the pending-request race)", async () => {
    const s = sentinel();
    let grant: (v: Sentinel) => void = () => {};
    request.mockReturnValue(new Promise((r) => (grant = r)));
    const k = keepAwake();
    k.release();
    grant(s);
    await flush();
    expect(s.release).toHaveBeenCalled();
    expect(awakeHeld()).toBe(false);
  });

  it("asks again when the browser drops the lock and the page is visible again", async () => {
    const first = sentinel();
    request.mockResolvedValueOnce(first).mockResolvedValueOnce(sentinel());
    const k = keepAwake();
    await flush();
    first.dispatchEvent(new Event("release"));
    expect(awakeHeld()).toBe(false);
    doc.dispatchEvent(new Event("visibilitychange"));
    await flush();
    expect(request).toHaveBeenCalledTimes(2);
    expect(awakeHeld()).toBe(true);
    k.release();
  });

  it("isn't held when refused, and a tap asks again", async () => {
    request.mockRejectedValueOnce(new DOMException("low battery", "NotAllowedError")).mockResolvedValueOnce(sentinel());
    const k = keepAwake();
    await flush();
    expect(awakeHeld()).toBe(false);
    retryAwake();
    await flush();
    expect(awakeHeld()).toBe(true);
    k.release();
  });

  it("doesn't ask while the page is hidden", async () => {
    doc.hidden = true;
    keepAwake().release();
    await flush();
    expect(request).not.toHaveBeenCalled();
  });
});
