// Asking again for map tiles that failed, without risking the ones on show. Load only from lazy chunks, like stored-tiles.ts.
import type { AddProtocolAction } from "maplibre-gl";

/** Tiles kept in memory at once: more than a view needs. */
const HELD = 100;

/**
 * `ask`, remembering which requests failed. `again` fetches one of those by itself and resolves to whether it has something
 * to draw; the map's next request for it (`map.refreshTiles`) is then answered from memory. It has to be in this order:
 * MapLibre drops whatever covers a tile's place as soon as it's told to reload it, and doesn't always put it back on failure.
 */
export function withRetries(ask: AddProtocolAction): { action: AddProtocolAction; again: (url: string) => Promise<boolean> } {
  const failed = new Set<string>();
  const held = new Map<string, Uint8Array>();
  return {
    action: async (request, abort) => {
      const tile = held.get(request.url);
      if (tile) return { data: tile.slice() }; // a copy: MapLibre hands its bytes to a worker
      try {
        return await ask(request, abort);
      } catch (error) {
        if (!abort.signal.aborted) failed.add(request.url);
        throw error;
      }
    },
    again: async (url) => {
      if (!failed.has(url)) return false;
      const { data } = await ask({ url, type: "arrayBuffer" }, new AbortController());
      failed.delete(url);
      if (!(data instanceof Uint8Array) || !data.byteLength) return false;
      held.set(url, data);
      const oldest = held.keys().next().value;
      if (held.size > HELD && oldest) held.delete(oldest);
      return true;
    },
  };
}
