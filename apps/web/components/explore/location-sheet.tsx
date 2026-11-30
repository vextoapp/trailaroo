"use client";
import { ACTIVE_REGION, HOME_AREA, type Position, rank, t } from "@trailaroo/core/client";
import type { Place } from "@trailaroo/core/places";
import { useDeferredValue, useEffect, useMemo, useState } from "react";
import { Icon } from "@/components/icon";
import { type Chosen, locate } from "@/lib/location";
import { loadPlaces } from "@/lib/places";
import { PlaceRow, placeItems } from "./place-row";
import { Sheet } from "./sheet";

type Props = {
  open: boolean;
  onClose: () => void;
  chosen: Chosen;
  from: Position;
  choose: (c: Chosen) => void;
  chooseLater: () => (c: Chosen) => boolean;
};
type Note = "denied" | "outside" | "unavailable" | undefined;

/** Where "near" means: GPS (asked only on tap), the home area, or a typed place (docs/mockups/explore.html #location-sheet). */
export default function LocationSheet({ open, onClose, chosen, from, choose, chooseLater }: Props) {
  const [note, setNote] = useState<Note>();
  const [locating, setLocating] = useState(false);
  const [typed, setTyped] = useState("");
  const query = useDeferredValue(typed);
  const [places, setPlaces] = useState<readonly Place[]>();
  const [failed, setFailed] = useState(false);
  // The sheet stays mounted once opened, so a load that failed (offline) is tried again each time it opens.
  useEffect(() => {
    if (!open || places) return;
    setFailed(false);
    loadPlaces().then(setPlaces, () => setFailed(true));
  }, [open, places]);
  const items = useMemo(() => placeItems(places ?? []), [places]);
  const results = useMemo(() => rank(query, items, from, 5), [query, items, from]);

  const done = () => {
    setTyped("");
    onClose();
  };
  const pick = (c: Chosen) => {
    choose(c);
    done();
  };
  const locateMe = async () => {
    setNote(undefined);
    setLocating(true);
    const commit = chooseLater(); // choosing Home or a place while GPS is slow wins
    const found = await locate();
    setLocating(false);
    if (!("at" in found)) setNote(found.note);
    else if (commit({ kind: "gps", at: found.at })) done();
  };
  const vars = { place: HOME_AREA.name, region: ACTIVE_REGION.name };

  return (
    <Sheet open={open} onClose={onClose} title={t("location.title")}>
      <ul className="rows">
        <li>
          <button type="button" className="row" onClick={locateMe} aria-busy={locating}>
            <span className="kind"><Icon id="i-locate" small /></span>
            <span className="grow"><strong>{t("location.useMine")}</strong><span className="meta">{locating ? t("location.locating") : t("location.useMineNote")}</span></span>
          </button>
        </li>
        <li>
          <button type="button" className="row" aria-current={chosen.kind === "home"} onClick={() => pick({ kind: "home" })}>
            <span className="kind"><Icon id={chosen.kind === "home" ? "i-check" : "i-pin"} small /></span>
            <span className="grow"><strong>{t("location.home", vars)}</strong><span className="meta">{t("location.homeNote")}</span></span>
          </button>
        </li>
      </ul>
      {note && <p className="notice" role="status">{t(`location.${note}`, vars)}</p>}
      <label className="search">
        <Icon id="i-search" />
        <span className="visually-hidden">{t("location.typePlace")}</span>
        <input type="search" name="place" autoComplete="off" placeholder={t("location.typePlaceHint")} value={typed} onChange={(e) => setTyped(e.target.value)} />
      </label>
      {query.trim() && (failed ? <p className="meta">{t("places.failed")}</p> : !places ? <p className="meta">{t("places.loading")}</p> : (
        <ul className="rows">
          {results.map((r) => (
            <PlaceRow key={`${r.item.name}|${r.item.at.join()}`} place={r.item.value} query={query} distM={r.distM}
              onPick={() => pick({ kind: "place", name: r.item.name, at: r.item.at, bbox: r.item.value[4] })} />
          ))}
        </ul>
      ))}
      <p className="meta">{t("location.private")}</p>
    </Sheet>
  );
}
