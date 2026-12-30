import type { Position } from "@trailaroo/core/client";
import type { Map as MapLibre } from "maplibre-gl";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { WAIT_MS } from "./stored-tiles";
import { watchForMap } from "./watch-for-map";

const HERE: Position = [149.12, -35.31];
const NEXT_TILE: Position = [148.92, -35.31];

/** A map with nothing drawn, whose frames the test plays, and a phone that answers when the test says. */
function setUp() {
  const page = new EventTarget();
  const phone = { onLine: false };
  vi.stubGlobal("window", page);
  vi.stubGlobal("navigator", phone);
  let at = HERE;
  let drawn = false;
  let frame = () => {};
  const map = {
    on: (_: string, f: () => void) => { frame = f; },
    getCenter: () => ({ lng: at[0], lat: at[1] }),
    querySourceFeatures: () => (drawn ? [{}] : []),
    triggerRepaint: () => frame(),
  } as unknown as MapLibre;
  const answers: ((yes: boolean) => void)[] = [];
  const said: boolean[] = [];
  const stop = watchForMap(map, () => new Promise((done) => answers.push(done)), (none) => said.push(none));
  return {
    answers, stop,
    says: () => said.at(-1),
    frame: () => frame(),
    move: (to: Position) => { at = to; frame(); },
    draw: () => { drawn = true; frame(); },
    signal: (on: boolean) => { phone.onLine = on; page.dispatchEvent(new Event(on ? "online" : "offline")); },
    answer: async (i: number, yes: boolean) => { answers[i]?.(yes); await vi.advanceTimersByTimeAsync(0); },
  };
}

beforeEach(() => void vi.useFakeTimers());
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

test("asks once per place, however many frames are drawn", async () => {
  const t = setUp();
  for (let i = 0; i < 5; i++) t.frame();
  await t.answer(0, false);
  for (let i = 0; i < 5; i++) t.frame();
  expect(t.says()).toBe(true);
  expect(t.answers).toHaveLength(1);
  t.move(NEXT_TILE);
  expect(t.answers).toHaveLength(2);
});

test("asks again when signal goes, and says nothing while there is signal", async () => {
  const t = setUp();
  t.frame();
  await t.answer(0, false);
  t.signal(true);
  expect(t.says()).toBe(false);
  t.signal(false);
  expect(t.answers).toHaveLength(2);
  await t.answer(1, true); // downloaded in between
  expect(t.says()).toBe(false);
});

test("no answer in time counts as no, until the map draws", async () => {
  const t = setUp();
  t.frame();
  expect(t.says()).toBeUndefined();
  await vi.advanceTimersByTimeAsync(WAIT_MS);
  expect(t.says()).toBe(true);
  await t.answer(0, true);
  t.draw();
  expect(t.says()).toBe(false);
});

test("an answer for a place the map has left isn't used, even when it comes last", async () => {
  const t = setUp();
  t.frame();
  t.move(NEXT_TILE);
  await t.answer(1, false);
  expect(t.says()).toBe(true);
  await t.answer(0, true);
  t.frame();
  expect(t.says()).toBe(true);
});

test("says nothing once stopped", async () => {
  const t = setUp();
  t.frame();
  t.stop();
  await t.answer(0, false);
  expect(t.says()).toBeUndefined();
});
