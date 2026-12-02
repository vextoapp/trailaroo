"use client";
import { type ApiList, apiListsSchema } from "@trailaroo/core/api";
import { ct } from "@trailaroo/core/community-i18n";
import dynamic from "next/dynamic";
import { useCallback, useEffect, useState } from "react";
import { Sheet } from "@/components/explore/sheet";
import { Icon } from "@/components/icon";
import { outbox } from "@/lib/outbox";
import { setSaved } from "@/lib/saved";

const ListFormSheet = dynamic(() => import("./list-form-sheet"), { ssr: false });

/** Saved to Favourites, and the other lists to add the trail to (docs/mockups/list.html). Opening it saves to Favourites. */
export default function SaveSheet({ slug, name, onClose }: { slug: string; name: string; onClose: () => void }) {
  const [lists, setLists] = useState<ApiList[]>();
  const [creating, setCreating] = useState(false);
  const [offline, setOffline] = useState(false);

  const toggle = useCallback((list: ApiList, on: boolean) => {
    void outbox().enqueue({ method: on ? "PUT" : "DELETE", path: `/v1/lists/${list.id}/items/${slug}` });
    setLists((all) => {
      const next = (all ?? []).map((l) => (l.id === list.id ? { ...l, contains: on, count: l.count + (on ? 1 : -1) } : l));
      setSaved(slug, next.some((l) => l.contains));
      return next;
    });
  }, [slug]);

  useEffect(() => {
    let alive = true;
    fetch(`/v1/me/lists?trail=${encodeURIComponent(slug)}`, { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error(String(r.status)))))
      .then((body: unknown) => {
        if (!alive) return;
        const all = apiListsSchema.parse(body);
        setLists(all);
        const fav = all.find((l) => l.system === "favourites");
        if (fav && !all.some((l) => l.contains)) toggle(fav, true); // a first tap on Save means "save it"
      })
      .catch(() => {
        if (!alive) return;
        // Offline: Favourites by trail alone, queued until there's signal.
        void outbox().enqueue({ method: "PUT", path: `/v1/me/favourites/${slug}` });
        setSaved(slug, true);
        setOffline(true);
      });
    return () => {
      alive = false;
    };
  }, [slug, toggle]);

  const fav = lists?.find((l) => l.system === "favourites");
  const title = !lists ? ct("save.title") : fav?.contains ? ct("save.title") : ct("save.titleRemoved");
  const count = (n: number) => (n === 1 ? ct("save.countOne") : ct("save.count", { count: n }));
  const who = (l: ApiList) => ct(l.visibility === "private" ? "list.private" : l.visibility === "link" ? "list.link" : "list.public");

  return (
    <>
      <Sheet open onClose={onClose} title={title} foot={<button type="button" className="btn btn-primary" onClick={onClose}>{ct("save.done")}</button>}>
        {offline && <p className="meta">{ct("save.offline")}</p>}
        {lists && (
          <fieldset className="field">
            <legend>{ct("save.alsoAdd", { trail: name })}</legend>
            <ul className="rows">
              {lists.map((l) => (
                <li key={l.id}>
                  <label className="row check-row">
                    <input type="checkbox" checked={Boolean(l.contains)} onChange={(e) => toggle(l, e.target.checked)} />
                    <span className="grow">
                      <strong>{l.system === "favourites" ? ct("saved.favourites") : l.name}</strong>
                      <span className="meta">{count(l.count)} · {who(l)}</span>
                    </span>
                  </label>
                </li>
              ))}
            </ul>
          </fieldset>
        )}
        <button type="button" className="btn" onClick={() => setCreating(true)}>
          <Icon id="i-plus" small />
          {ct("save.newList")}
        </button>
        {/* Nested inside this sheet: hiding the Save sheet would close (and end) the whole flow. */}
        {creating && (
        <ListFormSheet
          open
          onClose={() => setCreating(false)}
          onSaved={(list) => {
            setCreating(false);
            setLists((all) => [...(all ?? []), { ...list, contains: false }]);
            toggle({ ...list, contains: false }, true);
          }}
        />
        )}
      </Sheet>
    </>
  );
}
