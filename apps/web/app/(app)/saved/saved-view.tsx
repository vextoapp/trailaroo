"use client";
import { type ApiList, apiListsSchema } from "@trailaroo/core/api";
import { ct } from "@trailaroo/core/community-i18n";
import dynamic from "next/dynamic";
import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { Icon } from "@/components/icon";
import { daysAgo, readViewed, type Viewed } from "@/lib/recent";
import { isSignedIn, markSignedIn } from "@/lib/signed-in";

const SignInSheet = dynamic(() => import("@/components/auth/sign-in-sheet"), { ssr: false });
const ListFormSheet = dynamic(() => import("@/components/list-form-sheet"), { ssr: false });

const count = (n: number) => (n === 1 ? ct("save.countOne") : ct("save.count", { count: n }));
const VIS_ICON = { private: "i-lock", link: "i-share", public: "i-users" } as const;
const VIS_LABEL = { private: "list.private", link: "list.link", public: "list.public" } as const;

/** The Saved tab (docs/mockups/saved.html): Favourites, last viewed, your lists. */
export function SavedView() {
  const [lists, setLists] = useState<ApiList[] | "signed-out">();
  const [viewed, setViewed] = useState<Viewed[]>([]);
  const [sheet, setSheet] = useState<"sign-in" | "new">();

  const load = useCallback(async () => {
    if (!isSignedIn()) return setLists("signed-out");
    const res = await fetch("/v1/me/lists", { cache: "no-store" }).catch(() => undefined);
    if (res?.status === 401) {
      markSignedIn(false);
      return setLists("signed-out");
    }
    if (res?.ok) setLists(apiListsSchema.parse(await res.json()));
  }, []);
  useEffect(() => {
    setViewed(readViewed());
    void load();
  }, [load]);

  const fav = Array.isArray(lists) ? lists.find((l) => l.system === "favourites") : undefined;
  const own = Array.isArray(lists) ? lists.filter((l) => !l.system) : [];

  return (
    <>
      <div className="page-head">
        <h1>{ct("saved.title")}</h1>
        {Array.isArray(lists) && (
          <button type="button" className="btn" onClick={() => setSheet("new")}>
            <Icon id="i-plus" small />
            {ct("list.new")}
          </button>
        )}
      </div>
      {lists === "signed-out" && (
        <section className="card card-pad" style={{ display: "grid", gap: "var(--space-3)", maxWidth: "60ch", marginBottom: "var(--space-5)" }}>
          <p>{ct("saved.signedOut")}</p>
          <div><button type="button" className="btn btn-primary" onClick={() => setSheet("sign-in")}>{ct("auth.signIn")}</button></div>
        </section>
      )}
      <nav className="quick" aria-label={ct("saved.title")}>
        {fav && (
          <Link href={`/lists/${fav.id}`} prefetch={false}>
            <Icon id="i-saved-fill" />
            <strong>{ct("saved.favourites")}</strong>
            <span className="meta">{count(fav.count)}</span>
          </Link>
        )}
        <a href="#recent">
          <Icon id="i-clock" />
          <strong>{ct("saved.lastViewed")}</strong>
          <span className="meta">{ct("saved.lastViewedCount", { count: viewed.length })}</span>
        </a>
        <div aria-disabled="true">
          <Icon id="i-route" />
          <strong>{ct("saved.routes")}</strong>
          <span className="meta">{ct("saved.routesLater")}</span>
        </div>
        <div aria-disabled="true">
          <Icon id="i-download" />
          <strong>{ct("saved.downloads")}</strong>
          <span className="meta">{ct("saved.downloadsLater")}</span>
        </div>
      </nav>

      {own.length > 0 && (
        <section className="section" aria-labelledby="lists-h">
          <h2 id="lists-h">{ct("saved.lists")}</h2>
          <ul className="rows">
            {own.map((l) => (
              <li key={l.id}>
                <Link className="row" href={`/lists/${l.id}`} prefetch={false}>
                  <span className="grow">
                    <strong style={{ overflowWrap: "anywhere" }}>{l.name}</strong>
                    <span className="meta">{count(l.count)}</span>
                    <span className="vis"><Icon id={VIS_ICON[l.visibility]} small />{ct(VIS_LABEL[l.visibility])}</span>
                  </span>
                  <Icon id="i-chevron" />
                </Link>
              </li>
            ))}
          </ul>
        </section>
      )}

      <section className="section" aria-labelledby="recent-h" id="recent">
        <h2 id="recent-h">{ct("saved.recent")}</h2>
        {viewed.length ? (
          <ul className="rows">
            {viewed.map((v) => (
              <li key={v.slug}>
                <Link className="row" href={`/trails/${v.slug}`}>
                  <span className="grow"><strong>{v.name}</strong><span className="meta">{[v.park, daysAgo(v.at)].filter(Boolean).join(" · ")}</span></span>
                  <Icon id="i-chevron" />
                </Link>
              </li>
            ))}
          </ul>
        ) : (
          <p className="meta">{ct("saved.recentNone")}</p>
        )}
      </section>

      {sheet === "sign-in" && <SignInSheet open reason="save" onClose={() => setSheet(undefined)} onSignedIn={() => void load()} />}
      {sheet === "new" && (
        <ListFormSheet
          open
          onClose={() => setSheet(undefined)}
          onSaved={() => {
            setSheet(undefined);
            void load();
          }}
        />
      )}
    </>
  );
}
