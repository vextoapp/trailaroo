"use client";
import { ot } from "@trailaroo/core/offline-i18n";
import { type MouseEvent, type ReactNode, useEffect, useRef, useState } from "react";
import * as z from "zod/mini";
import { Icon } from "@/components/icon";
import { osmIdOf } from "@/lib/downloads/db";
import { StatusLine } from "./download-state";

/** On weak signal a request can hang without failing. */
const LIMIT_MS = 10_000;
/** How many show before "Show all". */
const FIRST = 5;

const slugsSchema = z.array(z.string());
const namesSchema = z.object({ features: z.array(z.object({ properties: z.object({ slug: z.string(), name: z.string() }) })) });

async function getJson(url: string, init?: RequestInit): Promise<unknown> {
  const res = await fetch(url, { ...init, signal: AbortSignal.timeout(LIMIT_MS) });
  if (!res.ok) throw new Error(`HTTP ${res.status} for ${url}`);
  return res.json();
}

/** Trail names by OSM number, which stays when a trail is renamed. The app keeps this list, so it's there with no signal. */
export function useTrailNames(wanted: boolean): Map<number, string> | undefined {
  const [names, setNames] = useState<Map<number, string>>();
  useEffect(() => {
    if (!wanted || names) return;
    let live = true;
    getJson("/trails.geojson")
      .then((list) => new Map(namesSchema.parse(list).features.map(({ properties: { slug, name } }) => [osmIdOf(slug), name])))
      .catch((error) => {
        console.error("downloads", error);
        return new Map<number, string>(); // names are made from the addresses then
      })
      .then((found) => live && setNames(found));
    return () => {
      live = false;
    };
  }, [wanted, names]);
  return names;
}

type Saved = { slugs?: string[]; failed: boolean; /** Asking again after it failed. */ asking?: boolean };
/** The trails the signed-in person has saved, on any device. `account` changes when that should be asked again; without one, as when someone else signs in, nothing is asked or kept. */
export function useSavedTrails(account: unknown): Saved & { retry: () => void } {
  const [found, setFound] = useState<Saved>({ failed: false });
  const [tries, setTries] = useState(0);
  useEffect(() => {
    void tries;
    if (!account) return setFound({ failed: false });
    let live = true;
    getJson("/v1/me/saved", { cache: "no-store" })
      .then((slugs) => live && setFound({ slugs: slugsSchema.parse(slugs), failed: false }))
      .catch((error) => {
        console.error("downloads", error);
        if (live) setFound(({ slugs }) => ({ slugs, failed: !slugs }));
      });
    return () => {
      live = false;
    };
  }, [account, tries]);
  return { ...found, retry: () => { setFound((all) => ({ ...all, asking: true })); setTries((n) => n + 1); } };
}

/** For something that can go: if it has focus then, focus moves to what `next` finds, else to the Downloads heading. */
export type KeepFocus = (next?: () => HTMLElement | null | undefined) => (el: HTMLElement | null) => () => void;

type Props = {
  trails: { slug: string; name: string }[];
  /** More than the first few, once that's asked for. */
  all: boolean;
  onShowAll: () => void;
  /** Ones that were asked for and couldn't even be written down. */
  lost: string[];
  onDownload: (slugs: string[]) => void;
  keepFocus: KeepFocus;
};

/** Saved on another device or before downloads were on, so without a copy here (docs/mockups/saved.html). */
export function NotOnPhone({ trails, all, onShowAll, lost, onDownload, keepFocus }: Props) {
  const list = useRef<HTMLUListElement>(null);
  const shown = all ? trails : trails.slice(0, FIRST);
  /** Not for the second tap of a double tap: the first one has moved another button under it. */
  const download = (slugs: string[]) => (e: MouseEvent) => {
    if (e.detail <= 1) onDownload(slugs);
  };
  return (
    <section className="group" aria-labelledby="nh-h">
      <GroupHead action={<button type="button" className="btn" ref={keepFocus()} onClick={download(trails.map(({ slug }) => slug))}>{ot("dl.downloadAll")}</button>} />
      <ul className="rows" ref={list}>
        {shown.map(({ slug, name }, i) => (
          <li key={slug} className="row" tabIndex={i === FIRST ? -1 : undefined} ref={keepFocus(() => [...(list.current?.querySelectorAll("button") ?? [])].at(Math.min(i, shown.length - 2)))}>
            <div className="grow dl">
              <strong>{name}</strong>
              {lost.includes(slug) && <StatusLine icon="i-alert" words={ot("dl.failedLine")} />}
            </div>
            <button type="button" className="btn" aria-label={ot("dl.downloadName", { name })} onClick={download([slug])}><Icon id="i-download" small />{ot("dl.download")}</button>
          </li>
        ))}
      </ul>
      {trails.length > FIRST && !all && (
        <div><button type="button" className="btn btn-quiet" ref={keepFocus(() => list.current?.querySelectorAll("li")[FIRST])} onClick={onShowAll}>{ot("dl.showAll")}</button></div>
      )}
    </section>
  );
}

/**
 * The button stays while it's asked again, and the words in the status say how that goes. Always on the page, with nothing
 * in it until then: a status that comes with its words often isn't read out.
 */
export function NotOnPhoneFailed({ failed, asking, onRetry, keepFocus }: { failed: boolean; asking: boolean; onRetry: () => void } & Pick<Props, "keepFocus">) {
  return (
    <section className={failed ? "group" : "visually-hidden"} aria-labelledby={failed ? "nh-h" : undefined}>
      {failed && <GroupHead />}
      <p role="status">{failed && ot(asking ? "dl.elsewhereLoading" : "dl.elsewhereFailed")}</p>
      {failed && <div><button type="button" className="btn" ref={keepFocus(() => document.getElementById("nh-h"))} onClick={onRetry}>{ot("dl.tryAgain")}</button></div>}
    </section>
  );
}

const GroupHead = ({ action }: { action?: ReactNode }) => <div className="section-head"><h3 id="nh-h" tabIndex={-1}>{ot("dl.elsewhere")}</h3>{action}</div>;
