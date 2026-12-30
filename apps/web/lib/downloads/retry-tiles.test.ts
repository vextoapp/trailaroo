import type { AddProtocolAction } from "maplibre-gl";
import { expect, test, vi } from "vitest";
import { withRetries } from "./retry-tiles";

const URL = "pmtiles://https://tiles.example/act/basemap.pmtiles/14/1/2";
const load = (action: AddProtocolAction, abort = new AbortController()) => action({ url: URL, type: "arrayBuffer" }, abort);
/** A network that fails until `up`. */
function network(data: unknown = new Uint8Array([1, 2])) {
  let working = false;
  const ask = vi.fn<AddProtocolAction>(async () => {
    if (!working) throw new Error("no signal");
    return { data };
  });
  return { ask, up: () => { working = true; }, down: () => { working = false; } };
}

test("a tile that failed is fetched again, then answered from memory, as often as it's asked for", async () => {
  const net = network();
  const { action, again } = withRetries(net.ask);
  await expect(load(action)).rejects.toThrow("no signal");
  net.up();
  expect(await again(URL)).toBe(true);
  net.down(); // signal goes again before the map asks
  const first = (await load(action)).data as Uint8Array<ArrayBuffer>;
  structuredClone(first, { transfer: [first.buffer] }); // as MapLibre does
  expect((await load(action)).data).toEqual(new Uint8Array([1, 2]));
  expect(await again(URL)).toBe(false); // done
});

test("a tile that fails again is still there to ask for next time", async () => {
  const net = network();
  const { action, again } = withRetries(net.ask);
  await expect(load(action)).rejects.toThrow();
  await expect(again(URL)).rejects.toThrow("no signal");
  net.up();
  expect(await again(URL)).toBe(true);
});

test("asks for nothing that didn't fail, or that was only cancelled", async () => {
  const net = network();
  const { action, again } = withRetries(net.ask);
  const abort = new AbortController();
  abort.abort();
  await expect(load(action, abort)).rejects.toThrow();
  net.ask.mockClear();
  expect(await again(URL)).toBe(false);
  expect(net.ask).not.toHaveBeenCalled();
});

test.each([["no picture", null], ["an empty tile", new Uint8Array()]])("%s has nothing to put on the map", async (_, data) => {
  const net = network(data);
  const { action, again } = withRetries(net.ask);
  await expect(load(action)).rejects.toThrow();
  net.up();
  expect(await again(URL)).toBe(false);
});
