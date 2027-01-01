"use client";
import type { Family } from "@trailaroo/core";
import {
  ACTIVE_REGION,
  activeCount,
  type CLIMBS,
  chipsWithData,
  type Difficulty,
  distanceM,
  type ExploreTrail,
  type Filters,
  filterParams,
  formatDistance,
  HOME_AREA,
  isCommunityTag,
  type LENGTHS,
  type MessageKey,
  matches,
  NO_FILTERS,
  parseFilters,
  rank,
  SORTS,
  type Sort,
  sortTrails,
  t,
} from "@trailaroo/core/client";
import type { Place } from "@trailaroo/core/places";
import type { ClosuresMessages } from "@trailaroo/core/trail-i18n";
import dynamic from "next/dynamic";
import Link from "next/link";
import { type ComponentType, type ReactNode, useCallback, useDeferredValue, useEffect, useMemo, useRef, useState } from "react";
import * as z from "zod/mini";
import { DifficultyBadge } from "@/components/difficulty-badge";
import { OfflineMark } from "@/components/downloads/offline-mark";
import type { Closures, ClosuresProps } from "@/components/explore/alert-badge";
import { Icon } from "@/components/icon";
import { LazyMap } from "@/components/lazy-map";
import { PreviewBanner } from "@/components/preview-banner";
import { Rating } from "@/components/rating";
import { SaveButton } from "@/components/save-button";
import { type BBox, useChosenLocation } from "@/lib/location";
import { highlight } from "@/lib/map-events";
import { addRecent } from "@/lib/recent";

// Loaded on first open, to keep first-load JS under budget (docs/perf/2026-11-28-m2-baseline.md).
const FiltersSheet = dynamic(() => import("@/components/explore/filters-sheet"), { ssr: false });
const SearchPanel = dynamic(() => import("@/components/explore/search-panel"), { ssr: false });
const LocationSheet = dynamic(() => import("@/components/explore/location-sheet"), { ssr: false });

export type ExploreCard = ExploreTrail & { facts: string; metaBase: string; cover: ReactNode };
type View = "list" | "map";
const DIFFS: Difficulty[] = ["easy", "moderate", "hard", "veryhard"];
const PAGE = 24;

const FAMILIES: { key: Family | undefined; label: MessageKey; icon: string }[] = [
  { key: undefined, label: "explore.all", icon: "i-explore" },
  { key: "foot", label: "explore.walks", icon: "f-foot" },
  { key: "bike", label: "explore.bikes", icon: "f-bike" },
];
const LENGTH_LABELS: Record<keyof typeof LENGTHS, MessageKey> = { short: "explore.short", mid: "explore.mid", long: "explore.long" };
const CLIMB_LABELS: Record<keyof typeof CLIMBS, MessageKey> = { low: "explore.climbLow", mid: "explore.climbMid", high: "explore.climbHigh" };

const ratingsSchema = z.array(z.object({ slug: z.string(), avg: z.nullable(z.number()), count: z.number(), tags: z.array(z.string()) }));

/**
 * Ratings and community tags change with every review, but the page is cached for 5 minutes: after load, fetch the
 * small /v1/ratings list and lay it over the cards. Offline or on error the built values stay.
 */
function useFreshRatings(built: ExploreCard[]): ExploreCard[] {
  const [fresh, setFresh] = useState<Map<string, { avg: number | null; count: number; tags: string[] }>>();
  useEffect(() => {
    const ctrl = new AbortController();
    fetch("/v1/ratings", { signal: ctrl.signal })
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error(String(r.status)))))
      .then((body: unknown) => {
        const parsed = ratingsSchema.safeParse(body);
        if (parsed.success) setFresh(new Map(parsed.data.map((r) => [r.slug, r])));
      })
      .catch(() => {});
    return () => ctrl.abort();
  }, []);
  return useMemo(() => {
    if (!fresh) return built;
    return built.map((c) => {
      const f = fresh.get(c.slug);
      const tags = [...c.tags.filter((tag) => !isCommunityTag(tag)), ...(f?.tags ?? []).filter(isCommunityTag)];
      return { ...c, tags, rating: f && f.avg !== null && f.count > 0 ? { avg: f.avg, count: f.count } : undefined };
    });
  }, [built, fresh]);
}

/** One row of single-choice chips with an "Any" chip first. */
function ChipRow<K extends string>({ label, any, value, options, onChange, render }: {
  label: string; any: string; value: K | undefined; options: readonly K[]; onChange: (v: K | undefined) => void; render: (k: K) => ReactNode;
}) {
  return (
    // biome-ignore lint/a11y/useSemanticElements: a fieldset would need a visible legend; the chips are labelled
    <div className="chips" role="group" aria-label={label}>
      <button type="button" className="chip" aria-pressed={value === undefined} onClick={() => onChange(undefined)}>{any}</button>
      {options.map((k) => (
        <button key={k} type="button" className="chip" aria-pressed={value === k} onClick={() => onChange(k)}>{render(k)}</button>
      ))}
    </div>
  );
}

/** The sort in use: "Most relevant" only while searching, and the default while searching. */
function effectiveSort(choice: Sort | undefined, searching: boolean): Sort {
  if (choice === "relevant" && !searching) return "closest";
  if (choice) return choice;
  return searching ? "relevant" : "closest";
}

export function ExploreView({ cards: builtCards, closuresMessages, locale }: { cards: ExploreCard[]; closuresMessages: ClosuresMessages; locale: string }) {
  const cards = useFreshRatings(builtCards);
  const [view, setView] = useState<View>("list");
  const [q, setQ] = useState("");
  const [filters, setFilters] = useState<Filters>(NO_FILTERS);
  const [sortChoice, setSortChoice] = useState<Sort | undefined>(); // undefined: the default for the current search
  const [limit, setLimit] = useState(PAGE);
  // Sheets load on first open, then stay mounted so they keep their state.
  const [sheet, setSheet] = useState<"filters" | "location">();
  const [loaded, setLoaded] = useState<{ filters?: true; location?: true }>({});
  const openSheet = (s: "filters" | "location") => {
    setLoaded((l) => ({ ...l, [s]: true }));
    setSheet(s);
  };
  const closeSheet = () => setSheet(undefined);
  const { chosen, from, label: place, choose, chooseLater } = useChosenLocation();
  // "Search this area": the list shows only trails starting inside the map's view, until cleared.
  const [area, setArea] = useState<BBox>();
  // biome-ignore lint/correctness/useExhaustiveDependencies: a new location starts a new area search
  useEffect(() => setArea(undefined), [chosen]);
  const focus = useMemo<BBox>(() => {
    if (chosen.kind === "home") return [...HOME_AREA.bbox];
    if (chosen.kind === "place" && chosen.bbox) return chosen.bbox;
    const [lon, lat] = chosen.at;
    return [lon - 0.05, lat - 0.05, lon + 0.05, lat + 0.05];
  }, [chosen]);
  const [searchOpen, setSearchOpen] = useState(false);
  const finderRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const restoringFocus = useRef(false); // closing hands focus back without reopening the panel
  /** Escape or the Close button: close the suggestions and hand focus back to the box. */
  const closeSearch = useCallback(() => {
    setSearchOpen(false);
    restoringFocus.current = true;
    inputRef.current?.focus({ preventScroll: true });
    restoringFocus.current = false;
  }, []);
  // Escape or a tap outside closes the suggestions.
  useEffect(() => {
    if (!searchOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || document.querySelector("dialog[open]")) return;
      e.preventDefault(); // a search box would also clear its text, and reopen the panel
      closeSearch();
    };
    const onDown = (e: PointerEvent) => {
      if (!finderRef.current?.contains(e.target as Node)) setSearchOpen(false);
    };
    document.addEventListener("keydown", onKey);
    document.addEventListener("pointerdown", onDown);
    return () => {
      document.removeEventListener("keydown", onKey);
      document.removeEventListener("pointerdown", onDown);
    };
  }, [searchOpen, closeSearch]);
  const pickPlace = (p: Place) => {
    choose({ kind: "place", name: p[0], at: [p[2], p[3]], bbox: p[4] });
    addRecent({ kind: "place", place: p });
    setQ("");
    setSearchOpen(false);
  };
  // On wide screens list and map sit side by side; on phones the map only loads when asked for.
  const [wide, setWide] = useState(false);
  useEffect(() => {
    const mq = matchMedia("(min-width: 1100px)");
    const update = () => setWide(mq.matches);
    update();
    mq.addEventListener("change", update);
    return () => mq.removeEventListener("change", update);
  }, []);
  // Official closures load after first paint (components/explore/alert-badge.tsx); until then, no badges and no filtering by them.
  const [ClosuresWatch, setClosuresWatch] = useState<ComponentType<ClosuresProps>>();
  const [closures, setClosures] = useState<Closures>();
  // When that chunk last failed to load: the couldn't-load line shows until it loads (tried again when back online).
  const [chunkFailedAt, setChunkFailedAt] = useState<number>();
  useEffect(() => {
    const load = () =>
      import("@/components/explore/alert-badge").then(
        (mod) => {
          setClosuresWatch(() => mod.default);
          window.removeEventListener("online", load);
        },
        () => setChunkFailedAt(Date.now()),
      );
    load();
    window.addEventListener("online", load);
    return () => window.removeEventListener("online", load);
  }, []);
  const closed = closures?.closed;
  const query = useDeferredValue(q.trim());
  const sort = effectiveSort(sortChoice, query !== "");

  // Search, filters, sort and view live in the URL (?q=…&feat=waterfall&view=map) so a filtered list can be shared.
  // The chosen location never does: it stays on the device.
  const [urlRead, setUrlRead] = useState(false);
  useEffect(() => {
    const params = new URLSearchParams(location.search);
    const parsed = parseFilters(params);
    setQ(params.get("q") ?? "");
    setFilters(parsed.filters);
    setSortChoice(parsed.sort);
    if (params.get("view") === "map") setView("map");
    setUrlRead(true);
  }, []);
  useEffect(() => {
    if (!urlRead) return; // don't overwrite a shared link before it has been read
    const params = filterParams(filters, sortChoice ?? "closest");
    if (sortChoice === "closest" && q) params.set("sort", "closest"); // not the default while searching
    if (q) params.set("q", q);
    if (view === "map") params.set("view", "map");
    const search = params.toString();
    history.replaceState(null, "", search ? `?${search}` : location.pathname);
  }, [q, filters, sortChoice, view, urlRead]);
  // A new search or filter starts again from the first page.
  // biome-ignore lint/correctness/useExhaustiveDependencies: reset only when the filters change
  useEffect(() => setLimit(PAGE), [query, filters, sort, area]);

  const chips = useMemo(() => chipsWithData(cards), [cards]);
  const searchItems = useMemo(() => cards.map((c) => ({ name: c.name, also: c.park, at: c.start, value: c.slug })), [cards]);
  const shown = useMemo(() => {
    const scores = query ? new Map(rank(query, searchItems, from, cards.length).map((r) => [r.item.value, r.score])) : undefined;
    const inArea = ({ start: [lon, lat] }: ExploreCard) => !area || (lon >= area[0] && lon <= area[2] && lat >= area[1] && lat <= area[3]);
    const kept = cards.filter((c) => (!scores || scores.has(c.slug)) && matches(c, filters, from, closed) && inArea(c));
    return sortTrails(kept, sort, from, scores);
  }, [cards, searchItems, query, filters, sort, from, area, closed]);
  const mapTrails = useMemo(() => shown.map(({ slug, start }) => ({ slug, start, closed: closed?.has(slug) })), [shown, closed]);
  const sheetCount = activeCount(filters);
  const anyFilter = filters.fam || filters.diff || filters.len || filters.climb || sheetCount > 0 || area;
  const count = shown.length === 1 ? t("explore.countOne") : t("explore.count", { count: shown.length });
  const [osmCreditBefore, osmCreditAfter] = t("credit.osm").split("{osm}");
  const [capadBefore, capadAfter] = t("credit.capad").split("{capad}");
  const [npwsBefore, npwsAfter] = closuresMessages["closures.credit"].split("{npws}");
  const [nearBefore, nearAfter] = t("explore.near").split("{place}");
  const set = (patch: Partial<Filters>) => setFilters((f) => ({ ...f, ...patch }));

  return (
    <main id="main" className="page explore" data-view={view}>
      <h1 className="visually-hidden">{t("explore.title")}</h1>
      <div className="ex-top">
        <div className="finder-wrap" ref={finderRef}>
          <form
            className="finder"
            onSubmit={(e) => {
              e.preventDefault();
              if (q.trim()) addRecent({ kind: "q", q: q.trim() });
              setSearchOpen(false);
            }}
          >
            <label>
              <b>{t("explore.where", { area: ACTIVE_REGION.name })}</b>
              <input
                ref={inputRef}
                type="search"
                name="q"
                autoComplete="off"
                placeholder={t("explore.searchPlaceholder")}
                aria-controls={searchOpen ? "search-panel" : undefined}
                value={q}
                onFocus={() => !restoringFocus.current && setSearchOpen(true)}
                onClick={() => setSearchOpen(true)}
                onChange={(e) => {
                  setQ(e.target.value);
                  setSearchOpen(true);
                }}
              />
            </label>
            <button className="go" type="submit" aria-label={t("explore.search")}><Icon id="i-search" /></button>
          </form>
          {searchOpen && (
            <SearchPanel q={q} setQ={setQ} trails={cards} trailItems={searchItems} from={from} onPickPlace={pickPlace} chooseLater={chooseLater} onClose={closeSearch} />
          )}
        </div>
        {/* biome-ignore lint/a11y/useSemanticElements: a fieldset would need a visible legend; the chips are labelled */}
        <div className="cats" role="group" aria-label={t("explore.activity")}>
          {FAMILIES.map((f) => (
            <button key={f.key ?? "all"} type="button" aria-pressed={filters.fam === f.key} onClick={() => set({ fam: f.key })}>
              <Icon id={f.icon} />{t(f.label)}
            </button>
          ))}
        </div>
        <div className="filter-rows">
          <ChipRow label={t("explore.length")} any={t("explore.anyLength")} value={filters.len} options={["short", "mid", "long"] as const} onChange={(len) => set({ len })} render={(k) => t(LENGTH_LABELS[k])} />
          <ChipRow label={t("explore.climbFilter")} any={t("explore.anyClimb")} value={filters.climb} options={["low", "mid", "high"] as const} onChange={(climb) => set({ climb })} render={(k) => t(CLIMB_LABELS[k])} />
          <ChipRow label={t("explore.difficulty")} any={t("explore.anyDifficulty")} value={filters.diff} options={DIFFS} onChange={(diff) => set({ diff })} render={(k) => <DifficultyBadge level={k} />} />
        </div>
      </div>

      <div className="ex-split">
        <section className="results" aria-labelledby="count">
          <PreviewBanner />
          <div className="results-bar">
            <div>
              <h2 id="count" className="ex-count num" aria-live="polite">{count}</h2>
              <p className="where">
                <span className="meta">{nearBefore}<strong>{place}</strong>{nearAfter}</span>
                <button type="button" className="btn btn-quiet" aria-label={t("location.changeLabel")} onClick={() => openSheet("location")}>{t("location.change")}</button>
              </p>
            </div>
            <p className="actions">
              {area && (
                <button type="button" className="chip" aria-pressed="true" aria-label={t("map.inAreaClear")} onClick={() => setArea(undefined)}>
                  {t("map.inArea")}<Icon id="i-close" small />
                </button>
              )}
              <button type="button" className="chip" onClick={() => openSheet("filters")}>
                <Icon id="i-filter" small />{sheetCount ? t("filters.openCount", { count: sheetCount }) : t("filters.open")}
              </button>
              <label className="sort">{t("sort.label")}
                <select name="sort" value={sort} onChange={(e) => setSortChoice(e.target.value as Sort)}>
                  {SORTS.filter((x) => (x !== "relevant" || query) && ((x !== "rated" && x !== "reviewed") || chips.rated)).map((x) => <option key={x} value={x}>{t(`sort.${x}`)}</option>)}
                </select>
              </label>
            </p>
          </div>
          {closures?.line ?? (chunkFailedAt !== undefined && !ClosuresWatch && <ClosuresFailed at={chunkFailedAt} m={closuresMessages} locale={locale} filterOff={filters.hideClosed} />)}
          {shown.length === 0 ? (
            anyFilter ? (
              <div className="results-none">
                <p>{t("explore.noneFiltered")}</p>
                <button type="button" className="btn" onClick={() => { setFilters(NO_FILTERS); setArea(undefined); }}>{t("explore.clearFilters")}</button>
              </div>
            ) : (
              <p>{t("explore.none", { q })}</p>
            )
          ) : (
            <div className="cards">
              {shown.slice(0, limit).map((c) => (
                <article
                  key={c.slug}
                  className="pcard"
                  data-tags={c.tags.join(" ")}
                  onMouseEnter={() => highlight(c.slug)}
                  onMouseLeave={() => highlight(null)}
                  onFocus={() => highlight(c.slug)}
                  onBlur={(e) => !e.currentTarget.contains(e.relatedTarget) && highlight(null)}
                >
                  {c.cover}
                  <SaveButton slug={c.slug} name={c.name} />
                  <div>
                    <h3><Link className="title-link" href={`/trails/${c.slug}`}>{c.name}</Link></h3>
                    <p className="facts num">{c.difficulty && <DifficultyBadge level={c.difficulty} />}{c.rating && <Rating avg={c.rating.avg} count={c.rating.count} />}<span>{c.facts}</span></p>
                    <p className="meta num">{[c.metaBase, t("explore.away", { distance: formatDistance(distanceM(from, c.start)) })].join(" · ")}</p>
                    <OfflineMark slug={c.slug} />
                  </div>
                  {/* Over the cover (CSS), but after the title in the DOM, so the trail's name is read first. */}
                  {closures?.badges.get(c.slug)}
                </article>
              ))}
            </div>
          )}
          {shown.length > limit && (
            <p className="ex-more">
              <button type="button" className="btn" onClick={() => setLimit((n) => n + PAGE)}>
                {t("explore.showMore", { count: Math.min(PAGE, shown.length - limit) })}
              </button>
            </p>
          )}
          <p className="credit" style={{ marginTop: "var(--space-5)" }}>
            {osmCreditBefore}<a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>{osmCreditAfter}
          </p>
          <p className="credit">
            {capadBefore}<a href="https://www.dcceew.gov.au/environment/land/nrs/science/capad">CAPAD 2024</a>{capadAfter}
          </p>
          <p className="credit">
            {npwsBefore}<a href="https://www.nationalparks.nsw.gov.au/alerts">{closuresMessages["closures.creditName"]}</a>{npwsAfter}
          </p>
          <p className="credit">{t("credit.photos")}</p>
        </section>
        <div className="map ex-map">
          {(wide || view === "map") && <LazyMap mode="all" label={t("explore.mapLabel", { count, area: place })} trails={mapTrails} focus={focus} onArea={setArea} closedKey={[closuresMessages["closures.mapKey"], closuresMessages["closures.legend"]]} />}
        </div>
      </div>

      {/* biome-ignore lint/a11y/useSemanticElements: same pattern as the mock-ups; a fieldset would need a visible legend */}
      <div className="segmented float-switch" role="group" aria-label={t("explore.view")}>
        <button type="button" aria-pressed={view === "list"} onClick={() => setView("list")}><Icon id="i-list" small />{t("explore.list")}</button>
        <button type="button" aria-pressed={view === "map"} onClick={() => setView("map")}><Icon id="i-map" small />{t("explore.map")}</button>
      </div>
      {loaded.filters && (
        <FiltersSheet open={sheet === "filters"} onClose={closeSheet} filters={filters} setFilters={setFilters} chips={chips} count={shown.length} place={place} closures={closuresMessages} canHideClosed={Boolean(closed)} />
      )}
      {ClosuresWatch && <ClosuresWatch cards={cards} messages={closuresMessages} locale={locale} hideClosed={filters.hideClosed} onChange={setClosures} />}
      {loaded.location && <LocationSheet open={sheet === "location"} onClose={closeSheet} chosen={chosen} from={from} choose={choose} chooseLater={chooseLater} />}
    </main>
  );
}

/** The closures code couldn't load: the same line the closures code shows when the file can't load (alert-badge.tsx), kept small. */
function ClosuresFailed({ at, m, locale, filterOff }: { at: number; m: ClosuresMessages; locale: string; filterOff: boolean }) {
  const [before = "", after = ""] = m["closures.tried"].split("{time}");
  const [src1 = "", src2 = ""] = before.split("{source}");
  const d = new Date(at);
  return (
    <div className="notice results-note" data-severity="warning" role="note">
      <Icon id="i-alert" />
      <div>
        <strong>{m["closures.error"]}</strong>{" "}
        <a href="https://www.nationalparks.nsw.gov.au/alerts" rel="noopener" target="_blank">{m["closures.link"]}<span className="visually-hidden"> {m["closures.newTab"]}</span></a>
        {filterOff && <> {m["closures.filterOff"]}</>}
      </div>
      <p className="src">
        {src1}<span className="from">{m["closures.source"]}</span>{src2}
        <time dateTime={d.toISOString()}>{d.toLocaleTimeString(locale, { timeZone: "Australia/Sydney", hour: "numeric", minute: "2-digit" })}</time>
        {after}
      </p>
    </div>
  );
}
