import { DEFAULT_LOCALE } from "@trailaroo/core/client";
import { ct } from "@trailaroo/core/community-i18n";
import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Icon } from "@/components/icon";
import { getProfile } from "@/lib/trails";

// People's pages aren't for search engines (SPEC > Privacy by default). Drawn fresh on every visit, never cached:
// a changed bio or a deleted account must show at once.
export const dynamic = "force-dynamic";
const monthFmt = new Intl.DateTimeFormat(DEFAULT_LOCALE, { month: "short", year: "numeric", timeZone: "Australia/Sydney" });
const dayFmt = new Intl.DateTimeFormat(DEFAULT_LOCALE, { day: "numeric", month: "short", timeZone: "Australia/Sydney" });
const stars = (n: number) => (n === 1 ? ct("reviews.starsOne") : ct("reviews.stars", { count: n }));
const initials = (name: string) =>
  name
    .split(/\s+/)
    .map((w) => w[0] ?? "")
    .join("")
    .slice(0, 2)
    .toUpperCase();

export async function generateMetadata({ params }: { params: Promise<{ handle: string }> }): Promise<Metadata> {
  const p = await getProfile((await params).handle);
  return { title: p ? p.name : ct("you.title"), robots: { index: false } };
}

/** A public profile (docs/mockups/user.html): name, bio, live reviews and public lists only. */
export default async function UserPage({ params }: { params: Promise<{ handle: string }> }) {
  const p = await getProfile((await params).handle);
  if (!p) notFound();
  return (
    <main id="main" className="app-main">
      <div className="profile-head">
        <span className="avatar l" aria-hidden="true">{initials(p.name)}</span>
        <div className="who">
          <h1 style={{ overflowWrap: "anywhere" }}>{p.name}</h1>
          <p className="meta">{ct("user.since", { handle: p.handle, date: monthFmt.format(new Date(p.joinedAt)) })}</p>
          {p.bio && <p style={{ overflowWrap: "anywhere" }}>{p.bio}</p>}
        </div>
      </div>
      <section className="section" aria-labelledby="u-rev-h">
        <h2 id="u-rev-h">{ct("user.reviews")}</h2>
        {p.reviews.length ? (
          <ul className="rows">
            {p.reviews.map((r) => (
              <li key={r.id}>
                <Link className="row" href={`/trails/${r.trail.slug}#review-${r.id}`} prefetch={false}>
                  <span className="grow">
                    <strong>{r.trail.name}</strong>
                    <span className="meta" style={{ overflowWrap: "anywhere" }}>
                      {ct("user.review", { stars: stars(r.rating), date: dayFmt.format(new Date(r.hikedOn)) })}
                      {r.body ? ` · ${r.body}` : ""}
                    </span>
                  </span>
                  <Icon id="i-chevron" />
                </Link>
              </li>
            ))}
          </ul>
        ) : (
          <p className="meta">{ct("user.reviewsNone")}</p>
        )}
      </section>
      {p.lists.length > 0 && (
        <section className="section" aria-labelledby="u-lists-h">
          <h2 id="u-lists-h">{ct("user.lists")}</h2>
          <ul className="rows">
            {p.lists.map((l) => (
              <li key={l.id}>
                <Link className="row" href={`/lists/${l.id}`} prefetch={false}>
                  <Icon id="i-users" />
                  <span className="grow">
                    <strong style={{ overflowWrap: "anywhere" }}>{l.name}</strong>
                    <span className="meta">{l.count === 1 ? ct("save.countOne") : ct("save.count", { count: l.count })}</span>
                  </span>
                  <Icon id="i-chevron" />
                </Link>
              </li>
            ))}
          </ul>
        </section>
      )}
      <p className="meta">{ct("user.privacy")}</p>
    </main>
  );
}
