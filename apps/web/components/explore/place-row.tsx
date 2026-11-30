import { formatDistance, type SearchItem, t } from "@trailaroo/core/client";
import type { Place } from "@trailaroo/core/places";
import type { ReactNode } from "react";
import { Icon } from "@/components/icon";

/** The typed part of a name, underlined when the name starts with it (docs/mockups `.search-panel mark`). */
export function Highlight({ name, query }: { name: string; query: string }) {
  const q = query.trim();
  if (!q || !name.toLowerCase().startsWith(q.toLowerCase())) return <>{name}</>;
  return (
    <>
      <mark>{name.slice(0, q.length)}</mark>
      {name.slice(q.length)}
    </>
  );
}

// Built once per place list, so search's per-item word cache survives the panel closing and reopening.
const itemsCache = new WeakMap<readonly Place[], SearchItem<Place>[]>();
export function placeItems(places: readonly Place[]): SearchItem<Place>[] {
  let items = itemsCache.get(places);
  if (!items) {
    items = places.map((p) => ({ name: p[0], at: [p[2], p[3]], value: p }));
    itemsCache.set(places, items);
  }
  return items;
}

const KIND_ICON = { place: "i-pin", park: "i-map", peak: "i-up", lake: "i-pin", waterfall: "i-pin", lookout: "i-pin" } as const;

/** One place in search results: name, kind and how far it is from the chosen location. */
export function PlaceRow({ place, query, distM, meta, onPick }: { place: Place; query: string; distM: number; meta?: ReactNode; onPick: () => void }) {
  return (
    <li>
      <button type="button" className="row" onClick={onPick}>
        <span className="kind"><Icon id={KIND_ICON[place[1]]} small /></span>
        <span className="grow">
          <strong><Highlight name={place[0]} query={query} /></strong>
          <span className="meta num">{meta ?? t("place.meta", { kind: t(`placeKind.${place[1]}`), distance: formatDistance(distM) })}</span>
        </span>
      </button>
    </li>
  );
}
