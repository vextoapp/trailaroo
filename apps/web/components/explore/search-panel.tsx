"use client";
import type { Family } from "@trailaroo/core";
import { ACTIVE_REGION, formatDistance, HOME_AREA, LAST_VIEWED_KEY, type Position, RECENT_SEARCHES_KEY, rank, type SearchItem, t } from "@trailaroo/core/client";
import type { Place, PlaceKind } from "@trailaroo/core/places";
import Link from "next/link";
import { useDeferredValue, useEffect, useMemo, useState } from "react";
import { Icon } from "@/components/icon";
import { clearStored } from "@/lib/device-store";
import { type Chosen, locate } from "@/lib/location";
import { loadPlaces } from "@/lib/places";
import { addRecent, daysAgo, type Recent, readRecent, readViewed, type Viewed } from "@/lib/recent";
import { Highlight, PlaceRow, placeItems } from "./place-row";

export type SearchTrail = { slug: string; name: string; park?: string; family: Family; start: Position };
type Props = {
  q: string;
  setQ: (q: string) => void;
  trails: readonly SearchTrail[];
  trailItems: readonly SearchItem<string>[];
  from: Position;
  onPickPlace: (p: Place) => void;
  chooseLater: () => (c: Chosen) => boolean;
  onClose: () => void;
};

const KINDS: PlaceKind[] = ["place", "park", "peak", "lake", "waterfall", "lookout"];
const TRAILS_SHOWN = 5;
const PLACES_SHOWN = 3;

/**
 * Unified search suggestions (docs/mockups/explore.html #search-panel). Runs on the device against our own place list.
 * Result links aren't prefetched: that would tell the server which trails matched what was typed.
 */
export default function SearchPanel({ q, setQ, trails, trailItems, from, onPickPlace, chooseLater, onClose }: Props) {
  const query = useDeferredValue(q.trim());
  const [places, setPlaces] = useState<readonly Place[]>();
  const [failed, setFailed] = useState(false);
  const [recent, setRecent] = useState<Recent[]>([]);
  const [viewed, setViewed] = useState<Viewed[]>([]);
  const [note, setNote] = useState<"denied" | "outside" | "unavailable">();
  useEffect(() => {
    loadPlaces().then(setPlaces, () => setFailed(true));
    setRecent(readRecent());
    setViewed(readViewed());
  }, []);

  const bySlug = useMemo(() => new Map(trails.map((x) => [x.slug, x])), [trails]);
  const parkCounts = useMemo(() => {
    const m = new Map<string, number>();
    for (const x of trails) if (x.park) m.set(x.park, (m.get(x.park) ?? 0) + 1);
    return m;
  }, [trails]);
  const items = useMemo(() => placeItems(places ?? []), [places]);
  const trailHits = useMemo(() => rank(query, trailItems, from, TRAILS_SHOWN), [query, trailItems, from]);
  const placeGroups = useMemo(() => {
    const hits = rank(query, items, from, items.length);
    return KINDS.map((kind) => ({ kind, hits: hits.filter((h) => h.item.value[1] === kind).slice(0, PLACES_SHOWN) })).filter((g) => g.hits.length);
  }, [query, items, from]);
  const shownViewed = viewed.filter((v) => bySlug.has(v.slug)); // a trail the nightly refresh removed would be a dead link

  const nearMe = async () => {
    setNote(undefined);
    const commit = chooseLater(); // picking a place while GPS is slow wins
    const found = await locate();
    if (!("at" in found)) setNote(found.note);
    else if (commit({ kind: "gps", at: found.at })) onClose();
  };
  const clear = (key: string, set: (v: []) => void) => {
    clearStored(key);
    set([]);
  };

  return (
    <section className="search-panel" id="search-panel" aria-label={t("search.label")} data-open="">
      <div className="head">
        <p className="meta">{query ? t("search.echo", { q: query }) : t("search.hint")}</p>
        <button type="button" className="btn btn-quiet" aria-label={t("search.close")} onClick={onClose}><Icon id="i-close" small /></button>
      </div>

      {!query ? (
        <>
          <ul className="rows">
            <li>
              <button type="button" className="row" onClick={nearMe}>
                <span className="kind"><Icon id="i-locate" small /></span>
                <span className="grow"><strong>{t("search.nearMe")}</strong><span className="meta">{t("search.nearMeNote")}</span></span>
              </button>
            </li>
          </ul>
          {note && <p className="notice" role="status">{t(`location.${note}`, { place: HOME_AREA.name, region: ACTIVE_REGION.name })}</p>}
          {recent.length > 0 && (
            <section aria-labelledby="recent-h">
              <div className="head"><h2 id="recent-h">{t("search.recent")}</h2><button type="button" className="btn btn-quiet" onClick={() => clear(RECENT_SEARCHES_KEY, setRecent)}>{t("search.clear")}</button></div>
              <ul className="rows">
                {recent.map((r) => (
                  <li key={r.kind === "q" ? `q${r.q}` : `p${r.place.join()}`}>
                    <button type="button" className="row" onClick={() => (r.kind === "q" ? setQ(r.q) : onPickPlace(r.place))}>
                      <span className="kind"><Icon id={r.kind === "q" ? "i-clock" : "i-pin"} small /></span>
                      <span className="grow">{r.kind === "q" ? r.q : r.place[0]}</span>
                    </button>
                  </li>
                ))}
              </ul>
            </section>
          )}
          {shownViewed.length > 0 && (
            <section aria-labelledby="viewed-h">
              <div className="head"><h2 id="viewed-h">{t("search.viewed")}</h2><button type="button" className="btn btn-quiet" onClick={() => clear(LAST_VIEWED_KEY, setViewed)}>{t("search.clear")}</button></div>
              <ul className="rows">
                {shownViewed.map((v) => (
                  <li key={v.slug}>
                    <Link className="row" prefetch={false} href={`/trails/${v.slug}`}>
                      <span className="kind"><Icon id={`f-${bySlug.get(v.slug)?.family ?? "foot"}`} small /></span>
                      <span className="grow"><strong>{v.name}</strong><span className="meta">{[v.park, t("search.viewedAgo", { ago: daysAgo(v.at) })].filter(Boolean).join(", ")}</span></span>
                    </Link>
                  </li>
                ))}
              </ul>
            </section>
          )}
          <p className="meta">{t("search.onDevice")}</p>
        </>
      ) : (
        <>
          {trailHits.length > 0 && (
            <div>
              <h2>{t("search.group.trails")}</h2>
              <ul className="rows">
                {trailHits.map((h) => {
                  const x = bySlug.get(h.item.value);
                  return x ? (
                    <li key={x.slug}>
                      <Link className="row" prefetch={false} href={`/trails/${x.slug}`} onClick={() => addRecent({ kind: "q", q: query })}>
                        <span className="kind"><Icon id={`f-${x.family}`} small /></span>
                        <span className="grow"><strong><Highlight name={x.name} query={query} /></strong>
                          <span className="meta num">{t("place.meta", { kind: x.park ?? t(`family.${x.family}`), distance: formatDistance(h.distM) })}</span></span>
                      </Link>
                    </li>
                  ) : null;
                })}
              </ul>
            </div>
          )}
          {placeGroups.map((g) => (
            <div key={g.kind}>
              <h2>{t(`search.group.${g.kind}`)}</h2>
              <ul className="rows">
                {g.hits.map((h) => {
                  const n = g.kind === "park" ? (parkCounts.get(h.item.name) ?? 0) : 0;
                  return (
                    <PlaceRow key={h.item.value.join()} place={h.item.value} query={query} distM={h.distM} onPick={() => onPickPlace(h.item.value)}
                      meta={n ? (n === 1 ? t("search.parkTrailsOne") : t("search.parkTrails", { count: n })) : undefined} />
                  );
                })}
              </ul>
            </div>
          ))}
          {failed ? <p className="meta">{t("places.failed")}</p> : !places ? <p className="meta">{t("places.loading")}</p> : null}
          {trailHits.length === 0 && placeGroups.length === 0 && (places || failed) && <p>{t("search.none", { q: query })}</p>}
          <p className="meta">{t("search.privacy")}</p>
        </>
      )}
    </section>
  );
}
