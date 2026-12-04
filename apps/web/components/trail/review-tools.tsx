"use client";
import { type ApiReview, apiReviewListSchema } from "@trailaroo/core/api";
import { ct } from "@trailaroo/core/community-i18n";
import dynamic from "next/dynamic";
import { type ReactNode, useCallback, useEffect, useState } from "react";
import { Icon } from "@/components/icon";
import { isSignedIn } from "@/lib/signed-in";
import { ReviewItem } from "./review-item";
import type { Posted } from "./write-review-sheet";

const WriteReviewSheet = dynamic(() => import("./write-review-sheet"), { ssr: false });
const SignInSheet = dynamic(() => import("@/components/auth/sign-in-sheet"), { ssr: false });
const ReportSheet = dynamic(() => import("./report-sheet"), { ssr: false });

export type ReviewToolsProps = { slug: string; trailName: string; total: number; nextCursor: number | null; initial: ReactNode };
type Sort = "newest" | "highest" | "lowest";
type Query = { q: string; sort: Sort; withPhotos: boolean; stars?: "5" | "1,2" };
const NO_QUERY: Query = { q: "", sort: "newest", withPhotos: false };
const isDefault = (x: Query) => !x.q.trim() && x.sort === "newest" && !x.withPhotos && !x.stars;

/** Icon and label for a post's status; hidden and removed posts read as still waiting. */
function statusOf(state: string): { icon: string; label: "status.live" | "status.pending" | "status.queued" } {
  switch (state) {
    case "live":
      return { icon: "i-check", label: "status.live" };
    case "queued":
      return { icon: "i-cloud-off", label: "status.queued" };
    default:
      return { icon: "i-clock", label: "status.pending" };
  }
}

function foundText(count: number, next: number | null): string {
  if (count === 0) return ct("reviews.foundNone");
  if (next !== null) return ct("reviews.found", { count: `${count}+` });
  return count === 1 ? ct("reviews.foundOne") : ct("reviews.found", { count });
}

function params(x: Query, cursor: number): string {
  const p = new URLSearchParams();
  if (x.q.trim()) p.set("q", x.q.trim());
  if (x.sort !== "newest") p.set("sort", x.sort);
  if (x.withPhotos) p.set("withPhotos", "1");
  if (x.stars) p.set("stars", x.stars);
  if (cursor) p.set("cursor", String(cursor));
  return p.size ? `?${p}` : "";
}

/** Write a review, search and filter reviews, and see your own posts' status (docs/mockups/review.html). */
export default function ReviewTools({ slug, trailName, total, nextCursor, initial }: ReviewToolsProps) {
  const [query, setQuery] = useState<Query>(NO_QUERY);
  const [results, setResults] = useState<{ reviews: ApiReview[]; next: number | null }>();
  /** The fresh first page (and later pages) from the API; until it arrives, the server-rendered `initial` shows. */
  const [base, setBase] = useState<{ reviews: ApiReview[]; next: number | null; total: number }>();
  const [more, setMore] = useState<{ reviews: ApiReview[]; next: number | null }>({ reviews: [], next: nextCursor });
  const [loading, setLoading] = useState(false);
  const [failed, setFailed] = useState(false);
  const [mine, setMine] = useState<ApiReview[]>([]);
  const [posted, setPosted] = useState<Posted[]>([]);
  const [sheet, setSheet] = useState<"write" | "sign-in">();
  const [reporting, setReporting] = useState<string>();
  const reportButton = (r: ApiReview) => (
    <p className="actions">
      <button type="button" className="btn btn-quiet" aria-label={ct("report.reviewLabel", { name: r.author.name })} onClick={() => (isSignedIn() ? setReporting(r.id) : setSheet("sign-in"))}>
        <Icon id="i-flag" small />
        {ct("report.button")}
      </button>
    </p>
  );

  const load = useCallback(
    async (x: Query, cursor: number) => {
      setLoading(true);
      setFailed(false);
      try {
        const res = await fetch(`/v1/trails/${slug}/reviews${params(x, cursor)}`, { cache: "no-store" });
        if (!res.ok) throw new Error(String(res.status));
        return apiReviewListSchema.parse(await res.json());
      } catch {
        setFailed(true);
        return undefined;
      } finally {
        setLoading(false);
      }
    },
    [slug],
  );

  // The page is cached for up to 5 minutes: fetch the current first page (and, signed in, your own reviews still waiting).
  const refresh = useCallback(
    () =>
      load(NO_QUERY, 0).then((list) => {
        if (!list) return;
        setMine(list.mine);
        setBase({ reviews: list.reviews, next: list.nextCursor, total: list.summary.count });
        setMore({ reviews: [], next: list.nextCursor });
      }),
    [load],
  );
  useEffect(() => {
    void refresh();
  }, [refresh]);

  // Search and filters, debounced so typing doesn't send a request per key.
  useEffect(() => {
    if (isDefault(query)) return setResults(undefined);
    const timer = setTimeout(() => {
      void load(query, 0).then((list) => list && setResults({ reviews: list.reviews, next: list.nextCursor }));
    }, 300);
    return () => clearTimeout(timer);
  }, [query, load]);

  useEffect(() => {
    if (location.hash !== "#write-review") return;
    setSheet(isSignedIn() ? "write" : "sign-in");
    history.replaceState(null, "", "#reviews"); // a reload shouldn't open the sheet again
  }, []);

  /** Where "show more" continues from: search results, the pages already added, or the fresh first page. */
  let next = more.next;
  if (results) next = results.next;
  else if (base && !more.reviews.length) next = base.next;

  const showMore = async () => {
    if (next === null) return;
    const list = await load(query, next);
    if (!list) return;
    if (results) setResults({ reviews: [...results.reviews, ...list.reviews], next: list.nextCursor });
    else setMore((m) => ({ reviews: [...m.reviews, ...list.reviews], next: list.nextCursor }));
  };

  const chip = (on: boolean, label: string, toggle: () => void) => (
    <button type="button" className="chip" aria-pressed={on} onClick={toggle}>{label}</button>
  );
  const sortChip = (s: Sort) => chip(query.sort === s, ct(`reviews.sort.${s}`), () => setQuery({ ...query, sort: s }));
  const count = results?.reviews.length ?? 0;
  const anyReviews = (base?.total ?? total) > 0;

  return (
    <>
      <div className="actions" style={{ marginTop: "var(--space-3)" }}>
        <button type="button" className="btn btn-primary" onClick={() => setSheet(isSignedIn() ? "write" : "sign-in")}>
          <Icon id="i-edit" small />
          {ct("reviews.write")}
        </button>
      </div>

      {[...posted.map((p) => ({ review: p.review, state: p.state })), ...mine.filter((m) => !posted.some((p) => p.review?.id === m.id)).map((m) => ({ review: m, state: m.state ?? "pending" }))].map(({ review, state }, i) => (
        <div key={review?.id ?? `queued-${i}`} className="card card-pad" style={{ marginTop: "var(--space-3)" }}>
          <p className="status-line" data-state={state === "live" ? "live" : "pending"} role="status">
            <Icon id={statusOf(state).icon} small />
            {ct(statusOf(state).label)}
          </p>
          {review && state !== "live" && <ReviewItem review={review} />}
          {state === "pending" && <p className="meta">{ct("status.pendingNote")}</p>}
        </div>
      ))}

      {anyReviews && (
        <>
          <label className="search" style={{ marginTop: "var(--space-4)" }}>
            <Icon id="i-search" />
            <span className="visually-hidden">{ct("reviews.search")}</span>
            <input type="search" name="review-q" autoComplete="off" placeholder={ct("reviews.searchPlaceholder")} value={query.q} onChange={(e) => setQuery({ ...query, q: e.target.value })} />
          </label>
          {/* biome-ignore lint/a11y/useSemanticElements: a fieldset would need a visible legend; the chips are labelled */}
          <div className="chips" style={{ marginTop: "var(--space-2)" }} role="group" aria-label={ct("reviews.filters")}>
            {sortChip("newest")}
            {sortChip("highest")}
            {sortChip("lowest")}
            {chip(query.withPhotos, ct("reviews.withPhotos"), () => setQuery({ ...query, withPhotos: !query.withPhotos }))}
            {chip(query.stars === "5", ct("reviews.fiveStars"), () => setQuery({ ...query, stars: query.stars === "5" ? undefined : "5" }))}
            {chip(query.stars === "1,2", ct("reviews.lowStars"), () => setQuery({ ...query, stars: query.stars === "1,2" ? undefined : "1,2" }))}
          </div>
        </>
      )}

      <div aria-live="polite">
        {results && (
          <p className="meta" style={{ marginTop: "var(--space-3)" }}>
            {foundText(count, next)}
          </p>
        )}
        {failed && (
          <p className="status-line" data-state="removed" style={{ marginTop: "var(--space-3)" }}>
            {ct("reviews.error")}{" "}
            <button type="button" className="btn btn-quiet" onClick={() => setQuery({ ...query })}>{ct("reviews.retry")}</button>
          </p>
        )}
      </div>

      {results ? results.reviews.map((r) => <ReviewItem key={r.id} review={r} actions={reportButton(r)} />) : (
        <>
          {base ? (base.total === 0 ? <p className="meta">{ct("reviews.none")}</p> : base.reviews.map((r) => <ReviewItem key={r.id} review={r} actions={reportButton(r)} />)) : initial}
          {more.reviews.map((r) => <ReviewItem key={r.id} review={r} actions={reportButton(r)} />)}
        </>
      )}
      {next !== null && (
        <p style={{ marginTop: "var(--space-3)" }}>
          <button type="button" className="btn" onClick={showMore} disabled={loading} aria-busy={loading}>
            {loading ? ct("reviews.loading") : ct("reviews.more")}
          </button>
        </p>
      )}

      <WriteReviewSheet
        open={sheet === "write"}
        onClose={() => setSheet(undefined)}
        slug={slug}
        trailName={trailName}
        onPosted={(p) => {
          setPosted((all) => [p, ...all]);
          setSheet(undefined);
          if (p.state === "live") void refresh(); // it's in the list now
        }}
      />
      {reporting && <ReportSheet target={{ type: "review", id: reporting }} onClose={() => setReporting(undefined)} />}
      <SignInSheet open={sheet === "sign-in"} reason="review" onClose={() => setSheet(undefined)} onSignedIn={() => setTimeout(() => setSheet("write"), 0)} />
    </>
  );
}
